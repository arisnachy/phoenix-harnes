package ai.phoenix.mobile;

public final class AttachmentFilePolicyProbe {
    public static void main(String[] args) {
        String safe=AttachmentFilePolicy.safeName("../secret\\report:2026.pdf");
        if(safe.contains("/")||safe.contains("\\")||safe.contains(":"))throw new AssertionError("unsafe path");
        if(AttachmentFilePolicy.safeName("..").equals(".."))throw new AssertionError("hidden relative path");
        if(!AttachmentFilePolicy.safeMime("text/csv").equals("text/csv")||!AttachmentFilePolicy.safeMime("file:///private").equals("application/octet-stream"))throw new AssertionError("mime");
        if(!AttachmentFilePolicy.inlineImage("image/png",4096)||AttachmentFilePolicy.inlineImage("text/csv",4096)||AttachmentFilePolicy.inlineImage("image/png",33L*1024*1024))throw new AssertionError("bounded inline");
        if(!AttachmentFilePolicy.nativePreview("application/pdf")||!AttachmentFilePolicy.nativePreview("text/csv")||AttachmentFilePolicy.nativePreview("application/vnd.openxmlformats-officedocument.wordprocessingml.document"))throw new AssertionError("native versus external");
        if(!AttachmentFilePolicy.nativePreview("application/vnd.phoenix.website+html")||!AttachmentFilePolicy.nativePreview("application/vnd.phoenix.canvas+html"))throw new AssertionError("web preview MIME");
        if(!AttachmentFilePolicy.webPreview("text/html")||AttachmentFilePolicy.webPreview("text/plain")||AttachmentFilePolicy.webPreview("image/svg+xml"))throw new AssertionError("static viewer allowlist");
        if(!WebsitePreviewPolicy.canPreview(1)||!WebsitePreviewPolicy.canPreview(WebsitePreviewPolicy.MAX_BYTES)||WebsitePreviewPolicy.canPreview(WebsitePreviewPolicy.MAX_BYTES+1L)||WebsitePreviewPolicy.canPreview(0)||WebsitePreviewPolicy.canPreview(-1)||WebsitePreviewPolicy.canPreview(32L*1024*1024))throw new AssertionError("preflight web bytes");
        String hostile="<script>alert(1)</script><img src=\"data:image/png;base64,AA==\"><form action=\"https://external.invalid\">";
        String preview=WebsitePreviewPolicy.document(hostile.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        if(!preview.endsWith(hostile)||preview.indexOf("Content-Security-Policy")>preview.indexOf("<script>")||!preview.contains("script-src 'none'")||!preview.contains("form-action 'none'")||!preview.contains("img-src data:"))throw new AssertionError("restricted policy before authored HTML");
        try{WebsitePreviewPolicy.document(new byte[WebsitePreviewPolicy.MAX_BYTES+1]);throw new AssertionError("oversized preview accepted");}catch(IllegalArgumentException expected){}
        if(!WebsitePreviewPolicy.embeddedResource("data:image/png;base64,AA==")||WebsitePreviewPolicy.embeddedResource("https://external.invalid/image.png")||WebsitePreviewPolicy.embeddedResource("file:///private")||WebsitePreviewPolicy.embeddedResource("content://private")||WebsitePreviewPolicy.embeddedResource("data:text/html;base64,AA=="))throw new AssertionError("embedded resource allowlist");
        System.out.println("Attachment classification, safe file names, MIME, and bounded inline preview verified");
    }
}