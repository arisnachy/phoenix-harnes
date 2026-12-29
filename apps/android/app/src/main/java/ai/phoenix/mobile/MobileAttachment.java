package ai.phoenix.mobile;

import java.io.ByteArrayOutputStream;
import java.security.MessageDigest;
import java.util.Base64;
import org.json.JSONObject;
import java.util.function.BooleanSupplier;

/** Fetches a visible, signed conversation attachment. No URLs or filesystem paths from the model. */
final class MobileAttachment {
    static byte[] fetch(Channel channel,JSONObject ref,BooleanSupplier allowed) throws Exception {
        String id=ref.getString("attachmentId");
        int size=ref.getInt("bytes");
        if(!id.matches("sha256:[0-9a-f]{64}")||size<=0||size>32*1024*1024||!allowed.getAsBoolean())throw new SecurityException();
        ByteArrayOutputStream out=new ByteArrayOutputStream(Math.min(size,256*1024));
        int offset=0;
        while(offset<size) {
            if(!allowed.getAsBoolean())throw new SecurityException();
            JSONObject reply=channel.request(new JSONObject().put("kind","attachment.read").put("id",id).put("offset",offset));
            if(!"attachment".equals(reply.getString("status"))||reply.getInt("offset")!=offset||reply.getInt("bytes")!=size||
                !ref.getString("mediaType").equals(reply.getString("mediaType")))throw new SecurityException();
            byte[] part=Base64.getDecoder().decode(reply.getString("base64"));
            if(part.length==0||part.length>256*1024||offset+part.length>size)throw new SecurityException();
            out.write(part);offset+=part.length;
            if(offset<size&&reply.optInt("next",-1)!=offset||offset==size&&!reply.isNull("next"))throw new SecurityException();
        }
        byte[] bytes=out.toByteArray();
        if(!allowed.getAsBoolean()||!MobileWire.matchesPin(id.substring(7),bytes))throw new SecurityException();
        return bytes;
    }
}
