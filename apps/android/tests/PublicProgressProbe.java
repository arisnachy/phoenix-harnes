package ai.phoenix.mobile;
import android.app.Instrumentation;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;

/** Run only on a disposable emulator user against a synthetic loopback fixture. */
public final class PublicProgressProbe extends Instrumentation {
    private String invitation;
    @Override public void onCreate(Bundle args){super.onCreate(args);invitation=args.getString("inviteB64");start();}
    @Override public void onStart(){
        Bundle result=new Bundle();
        try{
            SharedPreferences prefs=getTargetContext().getSharedPreferences("private",0);
            Channel channel=Channel.shared(prefs);
            if(!prefs.contains("target")){
                if(invitation==null)throw new AssertionError("QA invitation required");
                String json=new String(Base64.decode(invitation,Base64.DEFAULT),StandardCharsets.UTF_8);
                JSONObject target=Channel.invitation(json);
                if(!"10.0.2.2".equals(target.getString("address"))||target.getInt("port")!=29524)
                    throw new AssertionError("Probe requires its own emulator fixture");
                channel.pair(target);
            }
            JSONObject bound=new JSONObject(prefs.getString("target","{}"));
            if(!"10.0.2.2".equals(bound.optString("address"))||bound.optInt("port")!=29524
                ||!"fixture-workspace-24".equals(bound.optString("workspace"))
                ||!"fixture-chat-24".equals(bound.optString("session")))throw new AssertionError("Probe refused non-QA pairing");
            JSONObject snapshot=channel.request("session.read",null);
            JSONArray rows=snapshot.getJSONArray("messages");
            JSONObject row=rows.getJSONObject(0);
            JSONObject summary=row.getJSONObject("publicProgress");
            if(!"idle".equals(snapshot.getString("status"))
                ||!"Comparación de transporte".equals(summary.getString("title"))
                ||!"Verifiqué el tiempo de las dos alternativas.".equals(summary.getString("paragraph"))
                ||snapshot.toString().contains("QA-PRIVATE-NOT-FOR-DISPLAY"))
                throw new AssertionError("No genuine retained public advance in authenticated idle snapshot");
            result.putString("stream","Authenticated idle snapshot includes the exact retained public advance; hidden text absent.");
            finish(-1,result);
        }catch(Throwable ex){
            result.putString("stream","FAIL: "+ex.getClass().getSimpleName());
            finish(0,result);
        }
    }
}
