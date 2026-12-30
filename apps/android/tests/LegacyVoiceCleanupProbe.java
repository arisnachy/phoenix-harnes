package ai.phoenix.mobile;

import java.nio.file.Files;
import java.nio.file.Path;

public final class LegacyVoiceCleanupProbe {
    public static void main(String[] args) throws Exception {
        Path root=Files.createTempDirectory("phoenix-legacy-voice-test-");
        Path model=Files.createDirectory(root.resolve("voice-3cadd1ee6394adea1bd021217a0e650ede09a323"));
        Path weights=Files.write(model.resolve("vocoder.onnx"),new byte[]{1});
        Path marker=Files.write(model.resolve("ready"),new byte[]{2});
        Path partial=Files.write(model.resolve("download.tmp"),new byte[]{3});
        Path pairing=Files.write(root.resolve("pairing.keep"),new byte[]{4});
        Path other=Files.createDirectory(root.resolve("finix-live-omni"));
        Path otherWeights=Files.write(other.resolve("model.gguf"),new byte[]{5});
        try {
            if(!LegacyVoiceCleanup.retire(root.toFile()))throw new AssertionError("cleanup failed");
            if(Files.exists(model)||Files.exists(weights)||Files.exists(marker)||Files.exists(partial))
                throw new AssertionError("legacy model files remain");
            if(!Files.exists(pairing)||!Files.exists(otherWeights))throw new AssertionError("unrelated data removed");
            if(!LegacyVoiceCleanup.retire(root.toFile()))throw new AssertionError("retry not idempotent");
            System.out.println("Legacy voice removed; unrelated data preserved.");
        } finally {
            Files.deleteIfExists(weights);Files.deleteIfExists(marker);Files.deleteIfExists(partial);
            Files.deleteIfExists(model);Files.deleteIfExists(pairing);Files.deleteIfExists(otherWeights);
            Files.deleteIfExists(other);Files.deleteIfExists(root);
        }
    }
}
