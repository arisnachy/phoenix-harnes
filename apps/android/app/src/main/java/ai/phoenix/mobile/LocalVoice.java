package ai.phoenix.mobile;

import ai.onnxruntime.*;
import android.content.Context;
import java.io.*;
import java.net.URL;
import java.nio.*;
import java.nio.file.*;
import java.security.MessageDigest;
import java.text.Normalizer;
import java.util.*;
import java.util.function.BooleanSupplier;
import javax.net.ssl.HttpsURLConnection;
import org.json.*;

/** Fixed Spanish preset. Files are private, pinned and installed only on request. */
final class LocalVoice implements AutoCloseable {
    static final String REV="3cadd1ee6394adea1bd021217a0e650ede09a323";
    private static final String[] FILES={
        "onnx/duration_predictor.onnx c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db",
        "onnx/text_encoder.onnx c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff",
        "onnx/tts.json 42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09",
        "onnx/unicode_indexer.json 9bf7346e43883a81f8645c81224f786d43c5b57f3641f6e7671a7d6c493cb24f",
        "onnx/vector_estimator.onnx 883ac868ea0275ef0e991524dc64f16b3c0376efd7c320af6b53f5b780d7c61c",
        "onnx/vocoder.onnx 085de76dd8e8d5836d6ca66826601f615939218f90e519f70ee8a36ed2a4c4ba",
        "voice_styles/F1.json bbdec6ee00231c2c742ad05483df5334cab3b52fda3ba38e6a07059c4563dbc2",
    };
    private static File dir(Context c){return new File(c.getNoBackupFilesDir(),"voice-"+REV);}
    static boolean installed(Context c){return new File(dir(c),"ready").isFile();}
    static synchronized void install(Context c)throws Exception{
        File folder=dir(c);
        if(installed(c))return;
        if(!folder.isDirectory()&&!folder.mkdirs())throw new IOException();
        for(String entry:FILES){
            String[] pin=entry.split(" ");
            File dst=new File(folder,new File(pin[0]).getName());
            if(dst.isFile()&&pin[1].equals(hash(dst)))continue;
            File part=new File(folder,"download.tmp");
            HttpsURLConnection conn=(HttpsURLConnection)new URL("https://huggingface.co/Supertone/supertonic-3/resolve/"+REV+"/"+pin[0]).openConnection();
            conn.setConnectTimeout(15000);conn.setReadTimeout(45000);
            try{
                try(InputStream in=conn.getInputStream();OutputStream out=new FileOutputStream(part)){
                    byte[] b=new byte[65536];int n,total=0;
                    while((n=in.read(b))!=-1){
                        total+=n;if(total>270000000)throw new IOException();
                        out.write(b,0,n);
                    }
                }
                if(!pin[1].equals(hash(part)))throw new IOException();
                Files.move(part.toPath(),dst.toPath(),StandardCopyOption.REPLACE_EXISTING);
            }finally{conn.disconnect();part.delete();}
        }
        if(!new File(folder,"ready").createNewFile())throw new IOException();
    }
    private static String hash(File f)throws Exception{
        MessageDigest digest=MessageDigest.getInstance("SHA-256");
        try(InputStream in=new FileInputStream(f)){
            byte[] b=new byte[65536];int n;
            while((n=in.read(b))!=-1)digest.update(b,0,n);
        }
        StringBuilder out=new StringBuilder();
        for(byte b:digest.digest())out.append(String.format(Locale.ROOT,"%02x",b&255));
        return out.toString();
    }
    private final OrtEnvironment env=OrtEnvironment.getEnvironment();
    private final List<OrtSession> sessions=new ArrayList<>();
    private final JSONArray index;
    private final float[][][] ttl,dp;
    LocalVoice(Context c)throws Exception{
        File folder=dir(c);
        index=new JSONArray(read(folder,"unicode_indexer.json"));
        JSONObject style=new JSONObject(read(folder,"F1.json"));
        ttl=style(style,"style_ttl");dp=style(style,"style_dp");
        try(OrtSession.SessionOptions opts=new OrtSession.SessionOptions()){
            opts.setIntraOpNumThreads(2);opts.setInterOpNumThreads(1);
            opts.setCPUArenaAllocator(false);
            for(String name:new String[]{"duration_predictor","text_encoder","vector_estimator","vocoder"})
                sessions.add(env.createSession(new File(folder,name+".onnx").getPath(),opts));
        }catch(Exception e){close();throw e;}
    }
    public synchronized void close(){
        for(OrtSession s:sessions)try{s.close();}catch(Exception ignored){}
        sessions.clear();
    }
    private static String read(File folder,String name)throws Exception{
        return new String(Files.readAllBytes(new File(folder,name).toPath()),"UTF-8");
    }
    private static float[][][] style(JSONObject o,String key)throws Exception{
        JSONArray rows=o.getJSONObject(key).getJSONArray("data").getJSONArray(0);
        float[][][] out=new float[1][rows.length()][];
        for(int i=0;i<rows.length();i++){
            JSONArray row=rows.getJSONArray(i);out[0][i]=new float[row.length()];
            for(int j=0;j<row.length();j++)out[0][i][j]=(float)row.getDouble(j);
        }
        return out;
    }
    private Object infer(int model,Object... args)throws Exception{
        Map<String,OnnxTensor> feed=new HashMap<>();
        try{
            for(int i=0;i<args.length;i+=2)feed.put((String)args[i],OnnxTensor.createTensor(env,args[i+1]));
            try(OrtSession.Result result=sessions.get(model).run(feed)){return result.get(0).getValue();}
        }finally{for(OnnxTensor t:feed.values())t.close();}
    }
    static String clean(String text){
        return text.replaceAll("(?s)```.*?```|https?://\\S+|<[^>]*>"," ")
            .replaceAll("[^\\p{L}\\p{M}\\p{N}\\s.,:;'¡!¿?¡…-]"," ")
            .replace("PHOENIX","Fénix").replaceAll("\\s+"," ").trim();
    }
    static String expression(String text){
        if(text.matches("(?iu)^(?:ja){2,}\\b.*"))return text.replaceFirst("(?iu)^(?:ja){2,}\\b","<laugh>");
        if(text.matches("(?iu)^uf+\\b.*"))return text.replaceFirst("(?iu)^uf+\\b","<sigh>");
        return text.replaceFirst("…\\s+(?=\\p{L})","… <breath> ");
    }
    synchronized byte[] speak(String sentence,BooleanSupplier stop)throws Exception{
        if(stop.getAsBoolean()||sessions.isEmpty())throw new InterruptedException();
        String txt=Normalizer.normalize(expression(sentence),Normalizer.Form.NFKD);
        if(!txt.matches(".*[.!?…]$"))txt+=".";
        txt="<es>"+txt+"</es>";
        long[][] ids=new long[1][txt.length()];
        float[][][] mask=new float[1][1][txt.length()];Arrays.fill(mask[0][0],1f);
        for(int i=0;i<txt.length();i++){
            int id=index.optInt(txt.charAt(i),-1);ids[0][i]=id<0?index.getInt(32):id;
        }
        Object duration=infer(0,"text_ids",ids,"style_dp",dp,"text_mask",mask);
        float sec=duration instanceof float[]?((float[])duration)[0]:((float[][])duration)[0][0];
        if(!(sec>0&&sec<=25))throw new IOException();
        Object emb=infer(1,"text_ids",ids,"style_ttl",ttl,"text_mask",mask);
        int samples=(int)(sec*44100),len=(samples+3071)/3072;
        float[][][] latent=new float[1][144][len],lm=new float[1][1][len];
        Arrays.fill(lm[0][0],1f);Random r=new Random();
        for(float[] vec:latent[0])for(int i=0;i<len;i++)vec[i]=(float)r.nextGaussian();
        for(int step=0;step<4;step++){
            if(stop.getAsBoolean())throw new InterruptedException();
            latent=(float[][][])infer(2,"noisy_latent",latent,"text_emb",emb,"style_ttl",ttl,"text_mask",mask,
                "latent_mask",lm,"current_step",new float[]{step},"total_step",new float[]{4});
        }
        if(stop.getAsBoolean())throw new InterruptedException();
        Object audio=infer(3,"latent",latent);
        float[] pcm=audio instanceof float[][]?((float[][])audio)[0]:((float[][][])audio)[0][0];
        int n=Math.min(samples,pcm.length);
        ByteBuffer b=ByteBuffer.allocate(44+n*2).order(ByteOrder.LITTLE_ENDIAN);
        b.putInt(0x46464952).putInt(36+n*2).putInt(0x45564157).putInt(0x20746d66).putInt(16)
            .putShort((short)1).putShort((short)1).putInt(44100).putInt(88200).putShort((short)2)
            .putShort((short)16).putInt(0x61746164).putInt(n*2);
        double power=0;
        for(int i=0;i<n;i++){power+=pcm[i]*pcm[i];b.putShort((short)(Math.max(-1f,Math.min(1f,pcm[i]))*32767));}
        if(!(power>n*1e-8))throw new IOException();
        return b.array();
    }
}