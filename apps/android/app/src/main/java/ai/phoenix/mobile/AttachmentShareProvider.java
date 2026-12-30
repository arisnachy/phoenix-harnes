package ai.phoenix.mobile;

import android.content.*;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.os.SystemClock;
import java.io.*;
import java.util.*;

/** Grants a user-selected verified attachment, read only, through a short-lived opaque handle. */
public final class AttachmentShareProvider extends ContentProvider {
    private static final String AUTH="ai.phoenix.mobile.attachment";
    private static final long TTL=15*60*1000L;
    private static final Map<String,Entry> entries=new LinkedHashMap<>();
    private static final class Entry {
        final File file;final String name,type;final long expiry;
        Entry(File f,String n,String t){file=f;name=n;type=t;expiry=SystemClock.elapsedRealtime()+TTL;}
    }
    static String safeName(String name){return AttachmentFilePolicy.safeName(name);}
    static String safeMime(String type){return AttachmentFilePolicy.safeMime(type);}
    private static synchronized void prune(){
        Iterator<Map.Entry<String,Entry>> it=entries.entrySet().iterator();while(it.hasNext()){
            Entry e=it.next().getValue();if(e.expiry<SystemClock.elapsedRealtime()){it.remove();e.file.delete();}
        }
        while(entries.size()>=12){Iterator<Entry> oldest=entries.values().iterator();Entry e=oldest.next();oldest.remove();e.file.delete();}
    }
    static synchronized Uri grant(Context context,File file,String name,String mime)throws IOException{
        File dir=context.getCacheDir().getCanonicalFile();File actual=file.getCanonicalFile();
        if(!dir.equals(actual.getParentFile())||!actual.isFile()||!actual.getName().startsWith("phoenix-attachment-"))throw new IOException();
        prune();String token=UUID.randomUUID().toString();Entry e=new Entry(actual,safeName(name),safeMime(mime));entries.put(token,e);
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(()->{
            synchronized(AttachmentShareProvider.class){if(entries.get(token)==e){entries.remove(token);e.file.delete();}}
        },TTL+1000);
        return new Uri.Builder().scheme("content").authority(AUTH).appendPath(token).appendPath(e.name).build();
    }
    private synchronized Entry selected(Uri uri)throws FileNotFoundException{
        if(uri==null||!AUTH.equals(uri.getAuthority())||uri.getQuery()!=null||uri.getFragment()!=null||uri.getPathSegments().size()!=2)throw new FileNotFoundException();
        Entry entry; synchronized(AttachmentShareProvider.class){entry=entries.get(uri.getPathSegments().get(0));}
        if(entry==null||entry.expiry<SystemClock.elapsedRealtime()||!entry.name.equals(uri.getPathSegments().get(1))||!entry.file.isFile())throw new FileNotFoundException();return entry;
    }
    @Override public boolean onCreate(){File[] files=getContext().getCacheDir().listFiles();if(files!=null)for(File file:files)if(file.isFile()&&file.getName().startsWith("phoenix-attachment-")&&System.currentTimeMillis()-file.lastModified()>TTL)file.delete();return true;}
    @Override public String getType(Uri uri){try{return selected(uri).type;}catch(FileNotFoundException e){return null;}}
    @Override public Cursor query(Uri uri,String[] projection,String selection,String[] args,String sort){try{Entry e=selected(uri);MatrixCursor c=new MatrixCursor(new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE});c.addRow(new Object[]{e.name,e.file.length()});return c;}catch(FileNotFoundException e){return null;}}
    @Override public ParcelFileDescriptor openFile(Uri uri,String mode)throws FileNotFoundException{if(!"r".equals(mode))throw new FileNotFoundException();return ParcelFileDescriptor.open(selected(uri).file,ParcelFileDescriptor.MODE_READ_ONLY);}
    @Override public Uri insert(Uri uri,ContentValues values){throw new UnsupportedOperationException();}
    @Override public int update(Uri uri,ContentValues values,String selection,String[] args){throw new UnsupportedOperationException();}
    @Override public int delete(Uri uri,String selection,String[] args){throw new UnsupportedOperationException();}
}