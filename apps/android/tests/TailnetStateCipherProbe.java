package ai.phoenix.mobile;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

public final class TailnetStateCipherProbe {
    interface Operation {void perform() throws Exception;}
    private static void reject(Operation op)throws Exception {
        try {op.perform();throw new AssertionError("unexpected authenticated decrypt");}
        catch(GeneralSecurityException expected){}
    }
    public static void main(String[] args)throws Exception{
        KeyGenerator generator=KeyGenerator.getInstance("AES");
        generator.init(256);
        SecretKey key=generator.generateKey(),other=generator.generateKey();
        byte[] plain="opaque identity fixture".getBytes(StandardCharsets.UTF_8);
        byte[] first=TailnetStateCipher.seal(key,"state-key-a",plain);
        byte[] second=TailnetStateCipher.seal(key,"state-key-a",plain);
        if(Arrays.equals(first,second))throw new AssertionError("nonce repeated");
        if(!Arrays.equals(plain,TailnetStateCipher.open(key,"state-key-a",first)))throw new AssertionError("state not restored");
        if(!Arrays.equals(plain,TailnetStateCipher.open(key,"state-key-a",second)))throw new AssertionError("new encryption not restored");
        reject(()->TailnetStateCipher.open(key,"state-key-b",first));
        reject(()->TailnetStateCipher.open(other,"state-key-a",first));
        byte[] damaged=first.clone();damaged[damaged.length-1]^=1;
        reject(()->TailnetStateCipher.open(key,"state-key-a",damaged));
        byte[] wrongVersion=first.clone();wrongVersion[0]^=1;
        reject(()->TailnetStateCipher.open(key,"state-key-a",wrongVersion));
        reject(()->TailnetStateCipher.open(key,"state-key-a",new byte[10]));
        reject(()->TailnetStateCipher.seal(key,"",plain));
        if(TailnetStateCipher.storageKey("state-key-a").equals(TailnetStateCipher.storageKey("state-key-b")))throw new AssertionError("storage key collision");
        if(!TailnetStateCipher.storageKey("state-key-a").matches("[a-f0-9]{64}"))throw new AssertionError("storage key not opaque");
        System.out.println("PASS: identity encryption, random nonces, restored state, wrong key/name/version, tampering, truncated data, opaque storage keys");
    }
}
