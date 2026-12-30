package ai.phoenix.mobile;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Base64;
import org.json.JSONObject;

/** Foreground voice reply playback. In-memory PCM only; no call recordings. */
final class CallAudioPlayer {
    interface Listener{void done(String status);}
    private final Channel channel;
    private final Listener listener;
    private volatile boolean cancelled,suppressHostCancel;
    private volatile AudioTrack track;
    private final Runnable playing;
    CallAudioPlayer(Channel channel,Runnable playing,Listener listener){this.playing=playing;this.channel=channel;this.listener=listener;}
    void start(int seq,LocalVoice voice,String message){
        new Thread(()->{
            boolean began=false;
            if(voice!=null&&!message.isEmpty()&&message.length()<=32000){
                try{
                    String rest=LocalVoice.clean(message);
                    while(!cancelled&&!rest.isEmpty()){
                        int end=Math.min(rest.length(),150);
                        java.util.regex.Matcher pause=java.util.regex.Pattern.compile("[.!?…](?=\\s|$)").matcher(rest);
                        if(pause.find()&&pause.end()<=end)end=pause.end();
                        else if(end<rest.length()&&rest.lastIndexOf(' ',end)>0)end=rest.lastIndexOf(' ',end);
                        byte[] wav=voice.speak(rest.substring(0,end),()->cancelled);
                        rest=rest.substring(end).trim();
                        try{if(!cancelled){began=true;play(wav);}}finally{java.util.Arrays.fill(wav,(byte)0);}
                    }
                }catch(Exception|LinkageError error){
                    if(began&&!cancelled){listener.done("Se interrumpió la voz local");return;}
                }
            }
            if(began||cancelled||seq==0)listener.done("Llamada conectada");
            else run(seq);
        },"phoenix-call-audio").start();
    }
    void cancelWithoutHost(){suppressHostCancel=true;cancel();}
    void cancel(){cancelled=true;AudioTrack t=track;if(t!=null)try{t.pause();t.flush();}catch(Exception ignored){}}
    private void run(int seq){
        String status="Llamada conectada";
        try{
            JSONObject start=new JSONObject().put("kind","voice.speak").put("seq",seq);
            JSONObject ack;
            try{ack=channel.request(start);}catch(java.io.IOException interrupted){
                if(cancelled||interrupted instanceof Channel.AccessRejected)throw interrupted;
                ack=channel.request(start);
            }
            boolean cursor=ack.optBoolean("cursor"), batch=cursor&&ack.optBoolean("batch");
            boolean playedAny=false;
            int expected=0;
            ByteArrayOutputStream part=new ByteArrayOutputStream();
            long until=android.os.SystemClock.elapsedRealtime()+90000;
            while(!cancelled&&android.os.SystemClock.elapsedRealtime()<until) {
                JSONObject frame;
                if(cursor){
                    JSONObject request=new JSONObject().put("kind","voice.next").put("expected",expected);
                    if(batch)request.put("batch",true);
                    try{frame=channel.request(request);}
                    catch(java.io.IOException lost){
                        if(cancelled)break;
                        frame=channel.request(request);
                    }
                }else frame=channel.request("voice.next",null);
                String kind=frame.getString("kind");
                if(kind.equals("pending")){Thread.sleep(80);continue;}
                if(kind.equals("done")){if(part.size()!=0||!playedAny)throw new IllegalStateException("No audio delivered");break;}
                if(!kind.equals("audio")||frame.getInt("sequence")!=expected++)throw new IllegalStateException();
                byte[] chunk=Base64.getDecoder().decode(frame.getString("wav"));
                if(chunk.length>(batch?98304:12288)||part.size()+chunk.length>8*1024*1024)throw new IllegalStateException();
                part.write(chunk);until=android.os.SystemClock.elapsedRealtime()+90000;
                if(frame.getBoolean("endPart")){byte[] wav=part.toByteArray();part.reset();try{play(wav);playedAny=!cancelled;}finally{java.util.Arrays.fill(wav,(byte)0);}}
            }
            if(android.os.SystemClock.elapsedRealtime()>=until)throw new IllegalStateException();
        }catch(Exception ex){if(!cancelled)status="No se pudo reproducir la respuesta";}
        finally{
            if(!suppressHostCancel&&(cancelled||!status.equals("Llamada conectada")))try{channel.request("voice.cancel",null);}catch(Exception ignored){}
            listener.done(status);
        }
    }
    private void play(byte[] wav)throws Exception{
        if(cancelled)return;
        if(wav.length<44)throw new IllegalStateException("Invalid voice audio");
        ByteBuffer b=ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN);
        if(b.getInt(0)!=0x46464952||b.getInt(8)!=0x45564157)throw new IllegalStateException();
        int rate=0,start=0,size=0;
        for(int p=12;p+8<=wav.length;){
            int tag=b.getInt(p),n=b.getInt(p+4);
            if(n<0||n>wav.length-p-8)throw new IllegalStateException();
            if(tag==0x20746d66&&n>=16){
                if(b.getShort(p+8)!=1||b.getShort(p+10)!=1||b.getShort(p+22)!=16)throw new IllegalStateException();
                rate=b.getInt(p+12);
            }
            if(tag==0x61746164){start=p+8;size=n;break;}
            p+=8+n+(n&1);
        }
        if(rate<8000||rate>48000||size<=0||size%2!=0)throw new IllegalStateException();
        int minimum=AudioTrack.getMinBufferSize(rate,AudioFormat.CHANNEL_OUT_MONO,AudioFormat.ENCODING_PCM_16BIT);
        if(minimum<=0)throw new IllegalStateException("Unsupported audio format");
        int bufferBytes=(Math.max(minimum,rate/2)+1)&~1; // PCM16 mono requires complete two-byte frames.
        AudioTrack t=new AudioTrack.Builder().setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(new AudioFormat.Builder().setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
            .setBufferSizeInBytes(bufferBytes)
            .setTransferMode(AudioTrack.MODE_STREAM).build();
        if(t.getState()!=AudioTrack.STATE_INITIALIZED){t.release();throw new IllegalStateException("AudioTrack unavailable");}
        track=t;
        try{
            t.play();int offset=0;
            while(!cancelled&&offset<size){int n=t.write(wav,start+offset,Math.min(4096,size-offset));if(n<=0)throw new IllegalStateException();if(offset==0&&!cancelled)playing.run();offset+=n;}
            long deadline=android.os.SystemClock.elapsedRealtime()+Math.max(3000,(long)size*500/rate+2000);
            while(!cancelled&&t.getPlaybackHeadPosition()<size/2&&android.os.SystemClock.elapsedRealtime()<deadline)Thread.sleep(20);
            if(!cancelled&&t.getPlaybackHeadPosition()<size/2)throw new IllegalStateException("Playback did not drain");
        }finally{track=null;try{t.stop();}catch(Exception ignored){}t.release();}
    }
}
