package ai.phoenix.mobile;

import java.nio.charset.StandardCharsets;

/** Display-only HTML document. Authored markup is data, not Android authority. */
final class WebsitePreviewPolicy {
    static final int MAX_BYTES=16*1024*1024;
    static final String BASE="https://phoenix-preview.invalid/";
    static final String CSP="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
    static boolean canPreview(long bytes){return bytes>0&&bytes<=MAX_BYTES;}
    static String document(byte[] bytes){
        if(bytes==null||!canPreview(bytes.length))throw new IllegalArgumentException("HTML preview size");
        // Put restrictive policy before any authored tags. An authored later
        // policy cannot relax this earlier one. CSS and embedded assets survive.
        return "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\""+CSP+"\">"
            +"<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
            +new String(bytes,StandardCharsets.UTF_8);
    }
    static boolean embeddedResource(String url){
        return url!=null&&(url.startsWith("data:image/png;base64,")||url.startsWith("data:image/jpeg;base64,")||url.startsWith("data:image/webp;base64,")||url.startsWith("data:font/woff2;base64,")||url.startsWith("data:font/woff;base64,"));
    }
    private WebsitePreviewPolicy(){}
}
