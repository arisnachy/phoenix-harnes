package ai.phoenix.mobile;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Versioned, authenticated encryption for the embedded network node's local identity. */
final class TailnetStateCipher {
    private static final int VERSION=1,IV_BYTES=12,TAG_BYTES=16,MAX_BYTES=4*1024*1024;
    private TailnetStateCipher(){}
    private static byte[] name(String key)throws GeneralSecurityException{
        if(key==null||key.isEmpty()||key.length()>1024)throw new GeneralSecurityException("Invalid private state key");
        return ("PHOENIX-Tailnet-v1:"+key).getBytes(StandardCharsets.UTF_8);
    }
    static String storageKey(String key)throws GeneralSecurityException{
        byte[] hash=MessageDigest.getInstance("SHA-256").digest(name(key));
        StringBuilder out=new StringBuilder(64);
        for(byte b:hash){int v=b&255;out.append("0123456789abcdef".charAt(v>>>4));out.append("0123456789abcdef".charAt(v&15));}
        return out.toString();
    }
    static byte[] seal(SecretKey key,String stateKey,byte[] value)throws GeneralSecurityException{
        if(value==null||value.length>MAX_BYTES)throw new GeneralSecurityException("Invalid private state length");
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        // Let the provider generate a fresh nonce, including Android Keystore.
        cipher.init(Cipher.ENCRYPT_MODE,key);
        byte[] iv=cipher.getIV();
        if(iv==null||iv.length!=IV_BYTES)throw new GeneralSecurityException("Unexpected private state nonce");
        cipher.updateAAD(name(stateKey));
        byte[] encrypted=cipher.doFinal(value);
        if(encrypted.length!=value.length+TAG_BYTES)throw new GeneralSecurityException("Unexpected private state tag");
        byte[] result=new byte[1+IV_BYTES+encrypted.length];result[0]=VERSION;
        System.arraycopy(iv,0,result,1,IV_BYTES);
        System.arraycopy(encrypted,0,result,1+IV_BYTES,encrypted.length);
        return result;
    }
    static byte[] open(SecretKey key,String stateKey,byte[] envelope)throws GeneralSecurityException{
        if(envelope==null||envelope.length<1+IV_BYTES+TAG_BYTES||envelope.length>1+IV_BYTES+TAG_BYTES+MAX_BYTES||envelope[0]!=VERSION)
            throw new GeneralSecurityException("Invalid private state envelope");
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,key,new GCMParameterSpec(128,Arrays.copyOfRange(envelope,1,1+IV_BYTES)));
        cipher.updateAAD(name(stateKey));
        return cipher.doFinal(envelope,1+IV_BYTES,envelope.length-1-IV_BYTES);
    }
}
