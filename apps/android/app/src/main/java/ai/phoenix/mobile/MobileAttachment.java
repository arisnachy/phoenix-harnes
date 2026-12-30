package ai.phoenix.mobile;

import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.security.MessageDigest;
import java.util.Base64;
import org.json.JSONObject;
import java.util.function.BooleanSupplier;

/** Fetches a visible, signed conversation attachment. No URLs or filesystem paths from the model. */
final class MobileAttachment {
    static byte[] fetch(Channel channel,JSONObject ref,BooleanSupplier allowed) throws Exception {
        ByteArrayOutputStream out=new ByteArrayOutputStream();
        transfer(channel,ref,allowed,out);return out.toByteArray();
    }
    static void fetchTo(Channel channel,JSONObject ref,BooleanSupplier allowed,File file)throws Exception {
        boolean ok=false;try(FileOutputStream out=new FileOutputStream(file)){transfer(channel,ref,allowed,out);out.getFD().sync();ok=true;}finally{if(!ok)file.delete();}
    }
    private static void transfer(Channel channel,JSONObject ref,BooleanSupplier allowed,OutputStream out)throws Exception {
        String id=ref.getString("attachmentId");
        int size=ref.getInt("bytes");
        if(!id.matches("sha256:[0-9a-f]{64}")||size<=0||size>32*1024*1024||!allowed.getAsBoolean())throw new SecurityException();
        MessageDigest digest=MessageDigest.getInstance("SHA-256");
        int offset=0;
        while(offset<size) {
            if(!allowed.getAsBoolean())throw new SecurityException();
            JSONObject reply=channel.request(new JSONObject().put("kind","attachment.read").put("id",id).put("offset",offset));
            if(!"attachment".equals(reply.getString("status"))||reply.getInt("offset")!=offset||reply.getInt("bytes")!=size||
                !ref.getString("mediaType").equals(reply.getString("mediaType")))throw new SecurityException();
            byte[] part=Base64.getDecoder().decode(reply.getString("base64"));
            if(part.length==0||part.length>256*1024||offset+part.length>size)throw new SecurityException();
            out.write(part);digest.update(part);offset+=part.length;
            if(offset<size&&reply.optInt("next",-1)!=offset||offset==size&&!reply.isNull("next"))throw new SecurityException();
        }
        StringBuilder hash=new StringBuilder();for(byte value:digest.digest())hash.append(String.format(java.util.Locale.ROOT,"%02x",value&255));
        if(!allowed.getAsBoolean()||!id.substring(7).contentEquals(hash))throw new SecurityException();
    }
}
