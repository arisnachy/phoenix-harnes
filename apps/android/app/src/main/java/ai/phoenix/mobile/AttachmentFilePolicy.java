package ai.phoenix.mobile;

final class AttachmentFilePolicy {
    static String safeName(String name){
        String value=(name==null?"":name).replaceAll("[\\\\/\\p{Cntrl}<>:\"|?*]","_").trim().replaceFirst("^\\.+","");
        if(value.isEmpty()||value.equals(".")||value.equals(".."))value="Adjunto";
        if(value.length()>120){
            int dot=value.lastIndexOf('.');
            String ext=dot>0&&value.length()-dot<=12?value.substring(dot):"";
            value=value.substring(0,120-ext.length())+ext;
        }
        return value;
    }
    static String safeMime(String type){
        return type!=null&&type.matches("[a-z0-9][a-z0-9!#$&^_.+-]{0,62}/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}")?type:"application/octet-stream";
    }
    static boolean raster(String type){
        return java.util.Arrays.asList("image/png","image/jpeg","image/jpg","image/webp","image/gif","image/bmp","image/heic","image/heif","image/avif").contains(type);
    }
    static boolean inlineImage(String type,long bytes){return raster(type)&&bytes>0&&bytes<=32L*1024*1024;}
    static boolean webPreview(String type){return "text/html".equals(type)||"application/vnd.phoenix.website+html".equals(type)||"application/vnd.phoenix.canvas+html".equals(type);}
    static boolean nativePreview(String type){return webPreview(type)||raster(type)||type.startsWith("text/")||type.startsWith("audio/")||type.startsWith("video/")||type.equals("application/pdf");}
}