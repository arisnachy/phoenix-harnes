package ai.phoenix.mobile;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;

/** One narrowly scoped, idempotent migration. Never clears app or pairing data. */
final class LegacyVoiceCleanup {
    static final String DIRECTORY="voice-3cadd1ee6394adea1bd021217a0e650ede09a323";
    private static final String[] FILES={
        "duration_predictor.onnx","text_encoder.onnx","tts.json","unicode_indexer.json",
        "vector_estimator.onnx","vocoder.onnx","F1.json","download.tmp","ready"
    };
    static boolean present(File root) {return Files.exists(root.toPath().resolve(DIRECTORY),LinkOption.NOFOLLOW_LINKS);}
    static boolean retire(File root) {
        try {
            Path base=root.toPath().toRealPath();
            Path model=base.resolve(DIRECTORY);
            if(!Files.exists(model,LinkOption.NOFOLLOW_LINKS))return true;
            if(Files.isSymbolicLink(model)||!Files.isDirectory(model,LinkOption.NOFOLLOW_LINKS)
                ||!base.equals(model.toRealPath().getParent()))return false;
            for(String name:FILES) {
                Path file=model.resolve(name);
                if(!Files.exists(file,LinkOption.NOFOLLOW_LINKS))continue;
                if(Files.isSymbolicLink(file)||!Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS))return false;
                Files.delete(file);
            }
            // Ignore unrelated/unrecognized data, never recursively delete the root.
            try(java.nio.file.DirectoryStream<Path> pending=Files.newDirectoryStream(model)){
                if(pending.iterator().hasNext())return false;
            }
            Files.delete(model);
            return true;
        }catch(IOException|SecurityException failure){return false;}
    }
}
