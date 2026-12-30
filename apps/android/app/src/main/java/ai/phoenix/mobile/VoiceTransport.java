package ai.phoenix.mobile;
import org.json.JSONObject;
interface VoiceTransport {
    JSONObject request(String kind,String text)throws Exception;
    JSONObject request(JSONObject command)throws Exception;
}