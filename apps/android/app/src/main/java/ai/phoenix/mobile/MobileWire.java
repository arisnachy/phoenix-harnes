package ai.phoenix.mobile;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.Signature;
import java.util.Base64;

/** Protocol v1. The signing key can remain inside Android Keystore. */
public final class MobileWire {
    private MobileWire() {}

    public static String publicKey(PublicKey key) {
        return Base64.getEncoder().encodeToString(key.getEncoded());
    }

    public static String sign(PrivateKey key, String message) throws GeneralSecurityException {
        Signature signer = Signature.getInstance("SHA256withECDSA");
        signer.initSign(key);
        signer.update(message.getBytes(StandardCharsets.UTF_8));
        return Base64.getEncoder().encodeToString(signer.sign());
    }

    public static boolean matchesPin(String pin, byte[] leafCertificate) throws GeneralSecurityException {
        if (pin == null || !pin.matches("[0-9a-f]{64}")) return false;
        byte[] expected = new byte[32];
        for (int i = 0; i < expected.length; i++) {
            expected[i] = (byte)Integer.parseInt(pin.substring(i * 2, i * 2 + 2), 16);
        }
        return MessageDigest.isEqual(expected, MessageDigest.getInstance("SHA-256").digest(leafCertificate));
    }
}
