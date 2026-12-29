package ai.phoenix.mobile;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.util.Base64;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.Scanner;

/** The identical local Desktop Three.js stage, isolated from network and host APIs. */
final class FinixView extends WebView {
    FinixView(Context context) {
        super(context);
        setBackgroundColor(Color.TRANSPARENT);
        setFocusable(false);setClickable(false);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        getSettings().setJavaScriptEnabled(true);
        getSettings().setAllowFileAccess(false);getSettings().setAllowContentAccess(false);
        getSettings().setBlockNetworkLoads(true);
        getSettings().setDomStorageEnabled(false);
        setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){return true;}
        });
        try {
            String js;
            try(InputStream in=context.getAssets().open("finix-mobile.js");Scanner sc=new Scanner(in,"UTF-8")){
                sc.useDelimiter("\\A"); js=sc.next().replaceAll("(?i)</script","<\\\\/script");
            }
            String fallback="";
            try(InputStream in=context.getAssets().open("finix-team.png")) {
                Bitmap whole=BitmapFactory.decodeStream(in);
                Bitmap crop=Bitmap.createBitmap(whole,0,0,whole.getWidth()/3,whole.getHeight()/2);
                Bitmap thumb=Bitmap.createScaledBitmap(crop,180,180,true);
                ByteArrayOutputStream bytes=new ByteArrayOutputStream();
                thumb.compress(Bitmap.CompressFormat.PNG,100,bytes);
                fallback=Base64.encodeToString(bytes.toByteArray(),Base64.NO_WRAP);
                if(thumb!=crop)thumb.recycle();if(crop!=whole)crop.recycle();whole.recycle();
            }
            String html="<!doctype html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
                +"<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:\">"
                +"<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}canvas,.fallback{position:absolute;inset:0;width:100%;height:100%;object-fit:contain} .fallback{border-radius:50%} .rendered .fallback{display:none}</style></head>"
                +"<body><img class='fallback' alt='' src='data:image/png;base64,"+fallback+"'><canvas width='180' height='162'></canvas><script>"+js+"</script></body></html>";
            loadDataWithBaseURL("https://phoenix.finix.invalid/",html,"text/html","UTF-8",null);
        } catch(Exception ignored) { loadData("<html><body>✦</body></html>","text/html","UTF-8"); }
    }
    void activity(String name){
        if(name!=null&&name.matches("idle|preparing|thinking|searching|browsing|reading|writing|executing|generating-image|verifying|running-tools"))
            evaluateJavascript("window.phoenixActivity&&window.phoenixActivity('"+name+"')",null);
    }
}
