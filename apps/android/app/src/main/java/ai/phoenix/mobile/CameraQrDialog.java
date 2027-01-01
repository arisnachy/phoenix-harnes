package ai.phoenix.mobile;

import android.app.Activity;
import android.app.Dialog;
import android.hardware.Camera;
import android.graphics.ImageFormat;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

/** Foreground-only scanner. No recording, persistence, network or background camera. */
@SuppressWarnings("deprecation")
final class CameraQrDialog implements SurfaceHolder.Callback {
    interface Result { void found(String value); void error(String value); }
    private final Activity activity;
    private final Result result;
    private final ExecutorService decoding=Executors.newSingleThreadExecutor();
    private final AtomicBoolean busy=new AtomicBoolean();
    private final Dialog dialog;
    private Camera camera;
    private volatile boolean closed;
    private long lastFrame;

    CameraQrDialog(Activity activity,Result result) {
        this.activity=activity;
        this.result=result;
        dialog=new Dialog(activity);
        dialog.setTitle(MobileLocale.text("Escanear QR de vinculación"));
        LinearLayout layout=new LinearLayout(activity);layout.setOrientation(LinearLayout.VERTICAL);
        TextView help=new TextView(activity);help.setText(MobileLocale.text("Apunta al QR recién generado en tu PC."));
        help.setPadding(20,20,20,20);layout.addView(help);
        SurfaceView preview=new SurfaceView(activity);
        int height=(int)(activity.getResources().getDisplayMetrics().heightPixels*0.52);
        layout.addView(preview,new LinearLayout.LayoutParams(-1,height));
        Button cancel=new Button(activity);cancel.setText(MobileLocale.text("Cancelar"));cancel.setOnClickListener(v->close());layout.addView(cancel);
        preview.getHolder().addCallback(this);
        dialog.setContentView(layout);dialog.setOnDismissListener(d->close());
        dialog.show();
        if(dialog.getWindow()!=null)dialog.getWindow().setLayout(-1,-2);
    }

    @Override public void surfaceCreated(SurfaceHolder holder) {
        if(closed)return;
        try {
            camera=Camera.open();
            Camera.Parameters parameters=camera.getParameters();
            if(parameters.getSupportedPreviewFormats().contains(ImageFormat.NV21))parameters.setPreviewFormat(ImageFormat.NV21);
            if(parameters.getSupportedFocusModes().contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE))
                parameters.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            camera.setParameters(parameters);
            camera.setDisplayOrientation(90);
            camera.setPreviewDisplay(holder);
            camera.setPreviewCallback((data,cam)->{
                if(closed||data==null||System.currentTimeMillis()-lastFrame<250||!busy.compareAndSet(false,true))return;
                lastFrame=System.currentTimeMillis();
                Camera.Size size=cam.getParameters().getPreviewSize();
                int w=size.width,h=size.height;
                if(w<=0||h<=0||w>4096||h>4096||data.length<w*h){busy.set(false);return;}
                byte[] y=Arrays.copyOf(data,w*h);
                try { decoding.execute(()->decode(y,w,h)); } catch (RuntimeException e){busy.set(false);}
            });
            camera.startPreview();
        } catch (Exception e) { close();result.error(MobileLocale.text("No pude abrir la cámara. Usa Leer imagen QR.")); }
    }
    private void decode(byte[] y,int w,int h){
        try {
            PlanarYUVLuminanceSource source=new PlanarYUVLuminanceSource(y,w,h,0,0,w,h,false);
            String code=new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(source))).getText();
            // Reject unrelated QR links before presenting the confirmation screen.
            Channel.invitation(code);
            activity.runOnUiThread(()->{if(!closed){close();result.found(code);}});
        } catch(Exception ignored) { /* camera remains open to scan the valid private invitation */ }
        finally { Arrays.fill(y,(byte)0);busy.set(false); }
    }
    @Override public void surfaceChanged(SurfaceHolder h,int format,int width,int height) {}
    @Override public void surfaceDestroyed(SurfaceHolder h){ releaseCamera(); }
    private void releaseCamera(){
        if(camera!=null){try{camera.setPreviewCallback(null);camera.stopPreview();}catch(Exception ignored){}
            camera.release();camera=null;}
    }
    void close(){
        if(closed)return;closed=true;
        releaseCamera();decoding.shutdownNow();if(dialog.isShowing())dialog.dismiss();
    }
}