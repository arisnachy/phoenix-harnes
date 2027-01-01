package ai.phoenix.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.IOException;
import java.security.Key;
import java.security.KeyStore;
import java.security.GeneralSecurityException;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

/** Only the embedded tailnet engine's opaque identity is stored here. No login passwords. */
final class EmbeddedTailnetState {
    private static final String ALIAS="phoenix-tailnet-state-v1";
    private final SharedPreferences prefs;
    EmbeddedTailnetState(Context context){prefs=context.getApplicationContext().getSharedPreferences("phoenix_embedded_tailnet_v1",Context.MODE_PRIVATE);}
    private SecretKey key(boolean create)throws Exception{
        KeyStore store=KeyStore.getInstance("AndroidKeyStore");store.load(null);
        Key existing=store.getKey(ALIAS,null);
        if(existing instanceof SecretKey)return (SecretKey)existing;
        if(existing!=null||!create||!prefs.getAll().isEmpty())throw new GeneralSecurityException("Private identity key unavailable");
        KeyGenerator generator=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setRandomizedEncryptionRequired(true).build());
        return generator.generateKey();
    }
    synchronized byte[] read(String stateKey)throws Exception{
        String encoded=prefs.getString(TailnetStateCipher.storageKey(stateKey),null);
        if(encoded==null)return null;
        return TailnetStateCipher.open(key(false),stateKey,Base64.decode(encoded,Base64.NO_WRAP));
    }
    synchronized void write(String stateKey,byte[] value)throws Exception{
        String name=TailnetStateCipher.storageKey(stateKey);
        SharedPreferences.Editor editor=prefs.edit();
        if(value==null)editor.remove(name);
        else editor.putString(name,Base64.encodeToString(TailnetStateCipher.seal(key(true),stateKey,value),Base64.NO_WRAP));
        if(!editor.commit())throw new IOException("Private identity storage unavailable");
    }
}
