package ai.phoenix.mobile;

import android.content.Context;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.RenderProcessGoneDetail;
import android.view.ViewGroup;
import java.io.ByteArrayInputStream;

/** In-app static website viewer. No JS, bridges, external navigation,
 * storage, network, file or content access. Never hand HTML to an external
 * browser automatically. Download/share remain explicit original-file actions. */
final class PrivateWebsitePreview extends WebView {
    private boolean closed;
    PrivateWebsitePreview(Context context,byte[] bytes){
        super(context);
        try{
            WebSettings settings=getSettings();
            settings.setJavaScriptEnabled(false);
            settings.setJavaScriptCanOpenWindowsAutomatically(false);
            settings.setSupportMultipleWindows(false);
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setAllowFileAccessFromFileURLs(false);
            settings.setAllowUniversalAccessFromFileURLs(false);
            settings.setDomStorageEnabled(false);
            settings.setGeolocationEnabled(false);
            settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
            settings.setMediaPlaybackRequiresUserGesture(true);
            android.webkit.CookieManager.getInstance().setAcceptThirdPartyCookies(this,false);
            setImportantForAutofill(android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
            if(android.os.Build.VERSION.SDK_INT>=29)setImportantForContentCapture(android.view.View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS);
            settings.setDatabaseEnabled(false);
            settings.setSaveFormData(false);
            settings.setBlockNetworkLoads(true);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            settings.setUseWideViewPort(true);
            settings.setLoadWithOverviewMode(true);
            settings.setBuiltInZoomControls(true);
            settings.setDisplayZoomControls(false);
            setDownloadListener((url,userAgent,contentDisposition,mimetype,contentLength)->{});
            setWebViewClient(new WebViewClient(){
                @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){return true;}
                @Override public boolean shouldOverrideUrlLoading(WebView view,String url){return true;}
                @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request){return WebsitePreviewPolicy.embeddedResource(request.getUrl().toString())?null:blocked();}
                @Override public WebResourceResponse shouldInterceptRequest(WebView view,String url){return WebsitePreviewPolicy.embeddedResource(url)?null:blocked();}
                @Override public boolean onRenderProcessGone(WebView view,RenderProcessGoneDetail detail){
                    close();
                    android.widget.Toast.makeText(context,MobileLocale.text("No se pudo mostrar el archivo."),android.widget.Toast.LENGTH_SHORT).show();
                    return true;
                }
            });
            setContentDescription(MobileLocale.text("Vista web privada"));
            loadDataWithBaseURL(WebsitePreviewPolicy.BASE,WebsitePreviewPolicy.document(bytes),"text/html","UTF-8",null);
        }catch(RuntimeException error){close();throw error;}
    }
    private static WebResourceResponse blocked(){
        return new WebResourceResponse("text/plain","UTF-8",new ByteArrayInputStream(new byte[0]));
    }
    void close(){
        if(closed)return;
        closed=true;
        if(getParent() instanceof ViewGroup)((ViewGroup)getParent()).removeView(this);
        stopLoading();clearHistory();removeAllViews();destroy();
    }
}
