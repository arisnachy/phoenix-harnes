package ai.phoenix.mobile;

import android.content.*;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import java.io.*;

/** Explicit downloads and share/open actions for a locally verified file only. */
final class AttachmentExports {
    static Uri download(Context context,File source,String name,String type)throws IOException{
        ContentResolver resolver=context.getContentResolver();
        Uri collection=MediaStore.Downloads.EXTERNAL_CONTENT_URI;
        ContentValues fields=new ContentValues();
        fields.put(MediaStore.MediaColumns.DISPLAY_NAME,AttachmentFilePolicy.safeName(name));
        fields.put(MediaStore.MediaColumns.MIME_TYPE,AttachmentFilePolicy.safeMime(type));
        fields.put(MediaStore.MediaColumns.RELATIVE_PATH,Environment.DIRECTORY_DOWNLOADS+"/PHOENIX");
        fields.put(MediaStore.MediaColumns.IS_PENDING,1);
        Uri saved=resolver.insert(collection,fields);if(saved==null)throw new IOException("No destination");
        boolean success=false;
        try{
            try(InputStream in=new FileInputStream(source);OutputStream out=resolver.openOutputStream(saved,"w")){
                if(out==null)throw new IOException("No destination");
                byte[] buffer=new byte[65536];int count;while((count=in.read(buffer))!=-1)out.write(buffer,0,count);
            }
            fields.clear();fields.put(MediaStore.MediaColumns.IS_PENDING,0);
            if(resolver.update(saved,fields,null,null)!=1)throw new IOException("Download not published");
            success=true;return saved;
        }finally{if(!success)resolver.delete(saved,null,null);}
    }

    static Intent chooser(Context context,File file,String name,String type,boolean share)throws IOException{
        Uri uri=AttachmentShareProvider.grant(context,file,name,type);
        Intent request=share?new Intent(Intent.ACTION_SEND).setType(AttachmentFilePolicy.safeMime(type)).putExtra(Intent.EXTRA_STREAM,uri)
            :new Intent(Intent.ACTION_VIEW).setDataAndType(uri,AttachmentFilePolicy.safeMime(type));
        request.setClipData(ClipData.newUri(context.getContentResolver(),AttachmentFilePolicy.safeName(name),uri));
        request.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        Intent chooser=Intent.createChooser(request,share?MobileLocale.text("Compartir adjunto"):MobileLocale.text("Abrir adjunto con"));
        chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        chooser.setClipData(request.getClipData());
        return chooser;
    }
}