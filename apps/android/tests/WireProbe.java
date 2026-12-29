import ai.phoenix.mobile.MobileWire;
import java.security.KeyPairGenerator;
import java.security.spec.ECGenParameterSpec;

public final class WireProbe {
    public static void main(String[] args) throws Exception {
        var generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp256r1"));
        var keys = generator.generateKeyPair();
        System.out.println(MobileWire.publicKey(keys.getPublic()));
        System.out.println(MobileWire.sign(keys.getPrivate(), args[0]));
        if (MobileWire.matchesPin("00".repeat(32), new byte[]{1,2,3})) throw new AssertionError();
    }
}
