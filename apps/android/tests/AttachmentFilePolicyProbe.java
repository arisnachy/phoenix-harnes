package ai.phoenix.mobile;

public final class AttachmentFilePolicyProbe {
    public static void main(String[] args) {
        String safe=AttachmentFilePolicy.safeName("../secret\\report:2026.pdf");
        if(safe.contains("/")||safe.contains("\\")||safe.contains(":"))throw new AssertionError("unsafe path");
        if(AttachmentFilePolicy.safeName("..").equals(".."))throw new AssertionError("hidden relative path");
        if(!AttachmentFilePolicy.safeMime("text/csv").equals("text/csv")||!AttachmentFilePolicy.safeMime("file:///private").equals("application/octet-stream"))throw new AssertionError("mime");
        if(!AttachmentFilePolicy.inlineImage("image/png",4096)||AttachmentFilePolicy.inlineImage("text/csv",4096)||AttachmentFilePolicy.inlineImage("image/png",33L*1024*1024))throw new AssertionError("bounded inline");
        if(!AttachmentFilePolicy.nativePreview("application/pdf")||!AttachmentFilePolicy.nativePreview("text/csv")||AttachmentFilePolicy.nativePreview("application/vnd.openxmlformats-officedocument.wordprocessingml.document"))throw new AssertionError("native versus external");
        System.out.println("Attachment classification, safe file names, MIME, and bounded inline preview verified");
    }
}