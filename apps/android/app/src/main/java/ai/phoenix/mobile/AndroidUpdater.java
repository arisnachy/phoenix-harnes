package ai.phoenix.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.provider.Settings;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/** Stable-only APK downloader. System installation remains a separate owner-confirmed operation. */
final class AndroidUpdater {
    static final String FILE="phoenix-stable-update.apk";
    static final class Release {
        final String version,digest,url;final int code;final boolean ready;
        Release(String version,int code,String digest,String url,boolean ready){this.version=version;this.code=code;this.digest=digest;this.url=url;this.ready=ready;}
        Release ready(){return new Release(version,code,digest,url,true);}
    }
    interface Listener{void result(Release release,String error);}
    private final Context context;private final AtomicBoolean running=new AtomicBoolean();
    AndroidUpdater(Context context){this.context=context.getApplicationContext();}
    private long installed()throws Exception{return context.getPackageManager().getPackageInfo(context.getPackageName(),0).getLongVersionCode();}
    boolean wifi(){
        ConnectivityManager manager=(ConnectivityManager)context.getSystemService(Context.CONNECTIVITY_SERVICE);if(manager==null)return false;
        NetworkCapabilities caps=manager.getNetworkCapabilities(manager.getActiveNetwork());return caps!=null&&(caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)||caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET));
    }
    void check(boolean download,Listener listener){
        if(!running.compareAndSet(false,true))return;
        new Thread(()->{try{
            JSONObject manifest=new JSONObject(new String(fetchSmall(UpdatePolicy.MANIFEST),java.nio.charset.StandardCharsets.UTF_8));
            String version=manifest.getString("version"),sha=manifest.getString("apkSha256"),signer=manifest.getString("signerSha256");
            int code=UpdatePolicy.versionCode(version,manifest.optInt("versionCode",0));
            if(!UpdatePolicy.SIGNER.equals(signer)||!UpdatePolicy.digest(sha))throw new SecurityException("manifest");
            if(!UpdatePolicy.newer(installed(),code)){listener.result(null,null);return;}
            Release release=new Release(version,code,sha,UpdatePolicy.download(manifest.getString("downloadCommit")),false);
            if(download){download(release);release=release.ready();}
            listener.result(release,null);
        }catch(Exception ex){listener.result(null,MobileLocale.text("No se pudo verificar la actualización. La versión actual sigue funcionando."));}finally{running.set(false);}},"phoenix-mobile-update").start();
    }
    void fetch(Release release,Listener listener){if(!running.compareAndSet(false,true))return;new Thread(()->{try{download(release);listener.result(release.ready(),null);}catch(Exception ex){listener.result(null,MobileLocale.text("La descarga no pasó la verificación. No se instaló nada."));}finally{running.set(false);}},"phoenix-mobile-download").start();}
    private static HttpURLConnection connect(String address)throws Exception{
        if(!address.startsWith("https://raw.githubusercontent.com/arisnachy/phoenix-harnes/"))throw new SecurityException("release origin");
        HttpURLConnection c=(HttpURLConnection)new URL(address).openConnection();c.setInstanceFollowRedirects(false);c.setConnectTimeout(8000);c.setReadTimeout(20000);c.setRequestProperty("Accept-Encoding","identity");
        if(c.getResponseCode()!=200){c.disconnect();throw new IOException("release unavailable");}return c;
    }
    private static byte[] fetchSmall(String address)throws Exception{
        HttpURLConnection c=connect(address);try(InputStream in=c.getInputStream();ByteArrayOutputStream out=new ByteArrayOutputStream()){byte[] buffer=new byte[4096];int n;while((n=in.read(buffer))!=-1){if(out.size()+n>16384)throw new IOException("manifest size");out.write(buffer,0,n);}return out.toByteArray();}finally{c.disconnect();}
    }
    static File file(Context context){return new File(context.getCacheDir(),FILE);}
    private void download(Release release)throws Exception{
        if(!UpdatePolicy.newer(installed(),release.code))throw new SecurityException("version");
        File target=file(context),part=new File(context.getCacheDir(),"phoenix-stable-update.partial.apk");
        if(target.isFile()){try{verify(target,release);return;}catch(Exception ignored){}}
        HttpURLConnection c=connect(release.url);try{
            long expected=c.getContentLengthLong();if(expected>UpdatePolicy.MAX_BYTES)throw new IOException("size");
            try(InputStream in=c.getInputStream();FileOutputStream out=new FileOutputStream(part,false)){byte[] buffer=new byte[32768];int n;long total=0;while((n=in.read(buffer))!=-1){total+=n;if(total>UpdatePolicy.MAX_BYTES)throw new IOException("size");out.write(buffer,0,n);}out.getFD().sync();if(total<=0||expected>0&&expected!=total)throw new IOException("length");}
            verify(part,release);Files.move(part.toPath(),target.toPath(),StandardCopyOption.REPLACE_EXISTING,StandardCopyOption.ATOMIC_MOVE);
        }finally{c.disconnect();if(part.exists())part.delete();}
    }
    private static String sha(byte[] bytes)throws Exception{byte[] digest=MessageDigest.getInstance("SHA-256").digest(bytes);StringBuilder s=new StringBuilder();for(byte b:digest)s.append(String.format(java.util.Locale.US,"%02x",b));return s.toString();}
    private static String shaFile(File file)throws Exception{MessageDigest md=MessageDigest.getInstance("SHA-256");try(InputStream in=new FileInputStream(file)){byte[] buffer=new byte[32768];int n;while((n=in.read(buffer))!=-1)md.update(buffer,0,n);}StringBuilder s=new StringBuilder();for(byte b:md.digest())s.append(String.format(java.util.Locale.US,"%02x",b));return s.toString();}
    private void verify(File file,Release release)throws Exception{
        if(!file.isFile()||file.length()<=0||file.length()>UpdatePolicy.MAX_BYTES||!release.digest.equals(shaFile(file)))throw new SecurityException("digest");
        PackageManager pm=context.getPackageManager();PackageInfo archive=pm.getPackageArchiveInfo(file.getAbsolutePath(),PackageManager.GET_SIGNING_CERTIFICATES);
        if(archive==null||!context.getPackageName().equals(archive.packageName)||archive.getLongVersionCode()!=release.code||!UpdatePolicy.newer(installed(),archive.getLongVersionCode())||archive.signingInfo==null)throw new SecurityException("package/version");
        Signature[] signers=archive.signingInfo.getApkContentsSigners();if(signers==null||signers.length!=1||!UpdatePolicy.SIGNER.equals(sha(signers[0].toByteArray())))throw new SecurityException("signer");
        PackageInfo current=pm.getPackageInfo(context.getPackageName(),PackageManager.GET_SIGNING_CERTIFICATES);
        Signature[] installedSigners=current.signingInfo.getApkContentsSigners();if(installedSigners.length!=1||!UpdatePolicy.SIGNER.equals(sha(installedSigners[0].toByteArray())))throw new SecurityException("installed signer");
    }
    boolean canInstall(){return context.getPackageManager().canRequestPackageInstalls();}
    Intent permissionIntent(){return new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+context.getPackageName()));}
    void install(Release release,java.util.function.Consumer<Intent> success,java.util.function.Consumer<String> failure){new Thread(()->{try{verify(file(context),release);if(!canInstall())throw new SecurityException("system permission");Intent intent=new Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse("content://ai.phoenix.mobile.update/apk"),"application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);success.accept(intent);}catch(Exception e){failure.accept(MobileLocale.text("No se pudo confirmar el paquete de actualización. No se instaló nada."));}},"phoenix-mobile-install-check").start();}
}
