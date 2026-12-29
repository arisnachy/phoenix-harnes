package ai.phoenix.mobile;

import android.app.*;
import android.content.*;
import android.graphics.*;
import android.net.*;
import android.os.*;
import android.provider.*;
import android.widget.*;
import java.io.ByteArrayOutputStream;


final class PhoneTools {
    static final int PHOTO=72, DOCUMENT=73, DOT_REPLY=74;
    static boolean conserve(Context ctx){
        PowerManager power=ctx.getSystemService(PowerManager.class);
        BatteryManager battery=ctx.getSystemService(BatteryManager.class);
        int level=battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
        return power.isPowerSaveMode()||(level>=0&&level<16&&!battery.isCharging());
    }
    static String diagnostics(Context ctx){
        BatteryManager battery=ctx.getSystemService(BatteryManager.class);
        int level=battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
        ConnectivityManager cm=ctx.getSystemService(ConnectivityManager.class);
        NetworkCapabilities net=cm.getNetworkCapabilities(cm.getActiveNetwork());
        String link=net==null?"Sin red activa":net.hasTransport(NetworkCapabilities.TRANSPORT_VPN)?"VPN":
            net.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)?"WiFi":
            net.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)?"Datos móviles":"Otra conexión";
        StatFs fs=new StatFs(ctx.getFilesDir().getAbsolutePath());
        return "Android "+Build.VERSION.RELEASE+"  ·  "+link+"\nBatería  "+(level>=0&&level<=100?level+" %":"desconocida")+
            (battery.isCharging()?"  ·  Cargando":"")+"\nEspacio disponible  "+
            android.text.format.Formatter.formatFileSize(ctx,fs.getAvailableBytes())+
            "\nSincronización  "+(conserve(ctx)?"Ahorro de energía":"Normal")+
            "\n\nEstos datos se muestran solo aquí.";
    }
    static void pick(Activity host,int code){
        Intent picker=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(code==PHOTO?"image/*":code==DOT_REPLY?"text/plain":"*/*")
            .putExtra(Intent.EXTRA_LOCAL_ONLY,true);
        host.startActivityForResult(picker,code);
    }
    static void inspect(Activity host,Uri uri){
        String mime=host.getContentResolver().getType(uri);
        if(mime==null)mime="application/octet-stream";
        Intent open=new Intent(Intent.ACTION_VIEW).setDataAndType(uri,mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        if(mime.equals("application/vnd.android.package-archive")||mime.equals("application/octet-stream")){
            Toast.makeText(host,"Formato sin visor seguro. Para actualizar PHOENIX usa Actualizaciones.",Toast.LENGTH_LONG).show();return;
        }
        if(!mime.startsWith("image/")&&!mime.startsWith("audio/")&&!mime.startsWith("video/")&&
                !mime.equals("application/pdf")&&!mime.equals("text/plain"))throw new IllegalArgumentException();
        host.startActivity(Intent.createChooser(open,"Abrir el archivo seleccionado con…"));
    }
    static byte[] prepareImage(Context host,Uri uri)throws Exception{
        Bitmap bitmap=ImageDecoder.decodeBitmap(ImageDecoder.createSource(host.getContentResolver(),uri),(decoder,info,source)->{
            int w=info.getSize().getWidth(),h=info.getSize().getHeight();
            if((long)w*h>64000000||info.isAnimated())throw new IllegalArgumentException();
            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
            decoder.setTargetSampleSize(Math.max(1,(Math.max(w,h)+1023)/1024));
        });
        try{
            for(int side:new int[]{960,720,512,384}){
                double ratio=Math.min(1.0,side/(double)Math.max(bitmap.getWidth(),bitmap.getHeight()));
                int w=Math.max(1,(int)(bitmap.getWidth()*ratio)),h=Math.max(1,(int)(bitmap.getHeight()*ratio));
                Bitmap plain=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888);
                try{
                    Canvas canvas=new Canvas(plain);canvas.drawColor(Color.WHITE);
                    canvas.drawBitmap(bitmap,null,new Rect(0,0,w,h),new Paint(Paint.FILTER_BITMAP_FLAG));
                    for(int quality:new int[]{88,72,56}){
                        ByteArrayOutputStream out=new ByteArrayOutputStream();
                        if(plain.compress(Bitmap.CompressFormat.JPEG,quality,out)&&out.size()<=40960)return out.toByteArray();
                    }
                }finally{plain.recycle();}
            }
            throw new IllegalArgumentException();
        }finally{bitmap.recycle();}
    }
    static void draft(Activity host,String text,boolean whatsapp){
        if(text.isEmpty()){Toast.makeText(host,"Primero escribe el borrador.",Toast.LENGTH_LONG).show();return;}
        new AlertDialog.Builder(host).setTitle(whatsapp?"Revisar para WhatsApp":"Revisar evento")
            .setMessage(text+"\n\nCompleta y confirma en la otra aplicación.").setNegativeButton("Cancelar",null)
            .setPositiveButton("Continuar",(dialog,id)->{
                Intent intent=whatsapp?new Intent(Intent.ACTION_SEND).setType("text/plain")
                    .setPackage("com.whatsapp").putExtra(Intent.EXTRA_TEXT,text):
                    new Intent(Intent.ACTION_INSERT,CalendarContract.Events.CONTENT_URI).putExtra(CalendarContract.Events.TITLE,text);
                try{host.startActivity(intent);}catch(RuntimeException e){Toast.makeText(host,"Aplicación no disponible.",Toast.LENGTH_LONG).show();}
            }).show();
    }
}
