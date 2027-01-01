package ai.phoenix.mobile;

import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.UUID;
import javax.net.ssl.*;
import org.json.JSONObject;

final class Channel implements VoiceTransport {
    private final SharedPreferences prefs;
    private static final String ALIAS = "phoenix-mobile-v1";
    private String tlsPin;private SSLSocketFactory tlsFactory;
    static final class AccessRejected extends IOException { AccessRejected(){super("access rejected");} }
    private static Channel instance;
    static synchronized Channel shared(SharedPreferences prefs){
        if(instance==null)instance=new Channel(prefs);
        return instance;
    }
    Channel(SharedPreferences prefs) { this.prefs = prefs; MobileLocale.select(prefs.getString("hostLocale",null)); }

    static JSONObject invitation(String value) throws Exception {
        JSONObject obj = new JSONObject(value);
        String ip = obj.getString("address");
        int port = obj.getInt("port");
        if (!ip.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}")) throw new IOException();
        InetAddress addr = InetAddress.getByName(ip);
        byte[] b = addr.getAddress();
        boolean overlay = b[0] == 100 && (b[1] & 192) == 64 && obj.optBoolean("overlay");
        if (!ip.equals(addr.getHostAddress()) || !(addr.isSiteLocalAddress() || overlay)
            || port < 1024 || port > 65535 || port == 3080 || obj.getInt("version") != 1
            || !obj.getString("token").matches("[A-Za-z0-9_-]{43}") || !obj.getString("pin").matches("[a-f0-9]{64}")
            || obj.getString("workspace").isEmpty() || obj.getString("session").isEmpty()) throw new IOException();
        String transport=obj.optString("transport","");
        if(!transport.isEmpty()&&(!"embedded".equals(transport)||!overlay||port!=29443))throw new IOException();
        return obj;
    }

    private SSLSocketFactory factory(String pin)throws Exception {
        if(pin.equals(tlsPin)&&tlsFactory!=null)return tlsFactory;
        SSLContext tls = SSLContext.getInstance("TLSv1.3");
        tls.init(null, new TrustManager[]{new X509TrustManager() {
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException { throw new CertificateException(); }
            public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {
                try {
                    if (chain.length == 0 || !MobileWire.matchesPin(pin, chain[0].getEncoded())) throw new CertificateException();
                    chain[0].checkValidity();
                } catch (GeneralSecurityException e) { throw new CertificateException(e); }
            }
        }}, null);
        tlsPin=pin;tlsFactory=tls.getSocketFactory();return tlsFactory;
    }
    private JSONObject post(JSONObject target,String path,String body,String signature)throws Exception{
        EmbeddedTailnet engine=EmbeddedTailnet.current();
        String route=EmbeddedTargetPolicy.route(target.getString("address"),target.getInt("port"),target.optBoolean("overlay"),target.optString("transport",""),engine!=null&&engine.enabled(),true);
        if("embedded".equals(route)){
            JSONObject payload=new JSONObject(body);JSONObject speech=payload.optJSONObject("command");
            boolean typing=speech!=null&&"chat.activity".equals(speech.optString("kind"));
            boolean notices=speech!=null&&"session.read".equals(speech.optString("kind"))&&(speech.optBoolean("noticesOnly")||speech.optBoolean("notificationsOnly")||speech.has("notificationPreviewSeq"));
            boolean finalVoice=speech!=null&&speech.optBoolean("end")&&java.util.Arrays.asList("voice.frame","voice.note").contains(speech.optString("kind"));
            boolean routeCheck=speech!=null&&"session.read".equals(speech.optString("kind"))&&(speech.has("routeProbe")||speech.has("routeAck"));
            long timeout=routeCheck?3500:typing?TypingPulsePolicy.CONNECT_TIMEOUT_MS+TypingPulsePolicy.READ_TIMEOUT_MS:notices?4000:finalVoice?94000:12000;
            try{
                byte[] reply=engine.post(target.getString("address"),target.getString("pin"),path,signature,body.getBytes(StandardCharsets.UTF_8),timeout,(routeCheck||typing||notices)?4096:4194304);
                return new JSONObject(new String(reply,StandardCharsets.UTF_8));
            }catch(Exception e){
                String message=e.getMessage();
                if("private gateway rejected request".equals(message))throw new AccessRejected();
                if(message!=null&&(message.contains("gateway certificate")||message.contains("x509:")))throw new SSLException(MobileLocale.text("No se pudo verificar la huella privada"));
                throw new IOException(MobileLocale.text("Conexión privada incorporada no disponible"),e);
            }
        }
        if(!"legacy".equals(route))throw new IOException(MobileLocale.text("Conexión privada desactivada o pendiente"));
        URL url = new URL("https",target.getString("address"),target.getInt("port"),path);
        HttpsURLConnection c = (HttpsURLConnection)url.openConnection(Proxy.NO_PROXY);
        boolean success=false;
        try {
            c.setSSLSocketFactory(factory(target.getString("pin")));
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            JSONObject payload=new JSONObject(body);JSONObject speech=payload.optJSONObject("command");
            boolean typing=speech!=null&&"chat.activity".equals(speech.optString("kind"));
            boolean notices=speech!=null&&"session.read".equals(speech.optString("kind"))&&(speech.optBoolean("noticesOnly")||speech.optBoolean("notificationsOnly")||speech.has("notificationPreviewSeq"));
            boolean finalVoice=speech!=null&&speech.optBoolean("end")&&java.util.Arrays.asList("voice.frame","voice.note").contains(speech.optString("kind"));
            c.setConnectTimeout(typing?TypingPulsePolicy.CONNECT_TIMEOUT_MS:notices?1500:4000);
            c.setReadTimeout(typing?TypingPulsePolicy.READ_TIMEOUT_MS:notices?2500:finalVoice?90000:8000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type","application/json");
            c.setRequestProperty("X-Phoenix-Signature",signature);
            try (OutputStream out = c.getOutputStream()) { out.write(body.getBytes(StandardCharsets.UTF_8)); }
            if (c.getResponseCode() != 200) throw new AccessRejected();
            try (InputStream in = c.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) != -1) {
                    if (bytes.size() + n > ((typing||notices)?4096:4194304)) throw new IOException();
                    bytes.write(buf,0,n);
                }
                JSONObject result=new JSONObject(bytes.toString("UTF-8"));success=true;return result;
            }
        } finally { if(!success)c.disconnect(); }
    }

    static String pairingError(Exception error) {
        if(error instanceof AccessRejected)return MobileLocale.text("Desktop rechazó la invitación. Genera un QR nuevo y confirma antes de que caduque.");
        if(error instanceof SSLException)return MobileLocale.text("La conexión cifrada no se pudo verificar. Comprueba la huella SHA-256 y genera otro QR.");
        if(error instanceof SocketTimeoutException||error instanceof ConnectException||error instanceof NoRouteToHostException)
            return MobileLocale.text("No pude llegar a tu PC. Comprueba el mismo Wi-Fi, acceso privado y firewall local.");
        if(error instanceof GeneralSecurityException)return MobileLocale.text("Android no pudo preparar la clave privada de vinculación. Inténtalo otra vez.");
        return MobileLocale.text("No se pudo vincular. Comprueba que el acceso privado está activo y genera un QR nuevo.");
    }
    synchronized void pair(JSONObject target) throws Exception {
        // Never overwrite the existing Keystore identity on a repeated scan.
        if(prefs.contains("target"))throw new AccessRejected();
        KeyPairGenerator gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
        gen.initialize(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256).build());
        KeyPair keys = gen.generateKeyPair();
        String token = target.getString("token");
        String body = new JSONObject().put("token",token).put("publicKey",MobileWire.publicKey(keys.getPublic())).toString();
        String id = post(target,"/pair",body,MobileWire.sign(keys.getPrivate(),token)).getString("deviceId");
        JSONObject config = new JSONObject();
        for (String k : new String[]{"address","port","workspace","session","pin"}) config.put(k,target.get(k));
        config.put("overlay",target.optBoolean("overlay"));
        if(!target.optString("transport","").isEmpty())config.put("transport",target.getString("transport"));
        if (!prefs.edit().putString("target",config.put("deviceId",id).toString()).putLong("counter",0).commit()) throw new IOException();
    }

    @Override public synchronized JSONObject request(String kind, String text) throws Exception {
        JSONObject command = new JSONObject().put("kind",kind);
        if (text != null) command.put("text",text);
        return request(command);
    }

    /** Check freshness and binding again after acquiring the transport lock, before allocating a counter or signing. */
    synchronized void activity(long observedAt,String expectedTarget)throws Exception{
        if(changingChat||!TypingPulsePolicy.fresh(android.os.SystemClock.elapsedRealtime(),observedAt)
            ||!expectedTarget.equals(prefs.getString("target","")))return;
        requestBound(new JSONObject().put("kind","chat.activity"),null,false);
    }
    private volatile boolean changingChat;
    void chatReady(){changingChat=false;}
    @Override public synchronized JSONObject request(JSONObject command) throws Exception {
        return requestBound(command,null,false);
    }

    /** Bound a notification request again after taking the serialized signing/transport lock. */
    synchronized JSONObject notificationRequest(JSONObject command,String expectedTarget,boolean background)throws Exception{
        if(!expectedTarget.equals(prefs.getString("target",""))||expectedTarget.isEmpty()||
            (background&&!LocalNoticeService.backgroundAllowed(prefs,expectedTarget)))throw new AccessRejected();
        if(!"session.read".equals(command.optString("kind"))||command.length()!=2||
            (!command.optBoolean("notificationsOnly")&&!command.has("notificationPreviewSeq")))throw new AccessRejected();
        return requestBound(command,null,false);
    }
    synchronized void replaceNotificationChat(JSONObject receipt,String expectedTarget)throws Exception{
        if(!LocalNoticeService.backgroundAllowed(prefs,expectedTarget))throw new AccessRejected();
        replaceDeleted(receipt);chatReady();
    }

    /** Create the immutable call identity without waiting on the network lock. */
    CallLease newCall(){return new CallLease(new CallLeaseIdentity(prefs.getString("target","")));}
    final class CallLease implements VoiceTransport {
        private final CallLeaseIdentity identity;
        CallLease(CallLeaseIdentity identity){this.identity=identity;}
        @Override public JSONObject request(String kind,String text)throws Exception{
            JSONObject command=new JSONObject().put("kind",kind);
            if(text!=null)command.put("text",text);
            return request(command);
        }
        @Override public JSONObject request(JSONObject original)throws Exception{
            JSONObject command=new JSONObject(original.toString());
            String kind=command.getString("kind");
            if(!kind.equals("session.read")){
                if(!java.util.Arrays.asList("voice.start","voice.frame","voice.speak","voice.next","voice.cancel").contains(kind))throw new AccessRejected();
                command.put("call",identity.id);
            }
            JSONObject reply=requestBound(command,identity,false);
            if(kind.equals("voice.start")&&!identity.id.equals(reply.optString("call")))throw new AccessRejected();
            return reply;
        }
        void close(){identity.close();}
        void end()throws Exception{
            identity.close();
            requestBound(new JSONObject().put("kind","voice.end").put("call",identity.id),identity,true);
        }
    }

    private synchronized JSONObject requestBound(JSONObject command,CallLeaseIdentity identity,boolean ending) throws Exception {
        if(changingChat)throw new AccessRejected();
        String target=prefs.getString("target","");
        if(identity!=null&&!identity.permits(target,ending))throw new AccessRejected();
        JSONObject result=sendSigned(new JSONObject(target),command);
        // Pinned TLS + authenticated command; old hosts omit the optional locale field.
        if("session.read".equals(command.optString("kind"))&&result.has("localePreference")
            &&target.equals(prefs.getString("target",""))){
            String locale=result.isNull("localePreference")?null:result.optString("localePreference","");
            if(locale==null||MobileLocale.valid(locale)){
                if(locale==null)prefs.edit().remove("hostLocale").apply();
                else if(!locale.equals(prefs.getString("hostLocale",null)))prefs.edit().putString("hostLocale",locale).apply();
                MobileLocale.select(locale);
            }
        }
        return result;
    }
    private JSONObject sendSigned(JSONObject dest,JSONObject command)throws Exception{
        long next = prefs.getLong("counter",0)+1;
        if (!prefs.edit().putLong("counter",next).commit()) throw new IOException();
        JSONObject payload = new JSONObject().put("version",1).put("requestId",UUID.randomUUID().toString())
            .put("timestamp",System.currentTimeMillis()).put("counter",next).put("command",command);
        for (String key : new String[]{"workspace","session","deviceId"}) payload.put(key,dest.get(key));
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        String body = payload.toString();
        return post(dest,"/command",body,MobileWire.sign((PrivateKey)store.getKey(ALIAS,null),body));
    }
    private volatile long migrationRetryAt;
    boolean migrationDue(JSONObject reply){
        EmbeddedTailnet engine=EmbeddedTailnet.current();
        if(engine==null||!engine.enabled()||reply==null)return false;
        if(prefs.contains("pending_route_ack")&&reply.optBoolean("routeMigrationComplete"))return true;
        return android.os.SystemClock.elapsedRealtime()>=migrationRetryAt&&
            (reply.has("routeOffer")||prefs.contains("pending_route_ack"));
    }
    private static String targetHash(String target)throws Exception{
        return java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(target.getBytes(StandardCharsets.UTF_8)));
    }
    /** Only an ordinary foreground read can supply a migration offer. Verify the
     * same signed identity over the new pinned private listener before persisting.
     * Never retry a write, switch to a public address or replace the signing key.
     */
    synchronized boolean migrateFromRead(JSONObject reply)throws Exception{
        if(changingChat||reply==null||reply.optBoolean("deleted")||reply.optJSONArray("messages")==null)return false;
        EmbeddedTailnet engine=EmbeddedTailnet.current();
        if(engine==null||!engine.enabled())return false;
        String original=prefs.getString("target","");
        if(original.isEmpty())return false;
        JSONObject dest=new JSONObject(original);
        String pending=prefs.getString("pending_route_ack","");
        if("embedded".equals(dest.optString("transport",""))){
            if(pending.isEmpty())return false;
            if(reply.optBoolean("routeMigrationComplete")){
                prefs.edit().remove("pending_route_ack").commit();return false;
            }
            if(android.os.SystemClock.elapsedRealtime()<migrationRetryAt)return false;
            migrationRetryAt=android.os.SystemClock.elapsedRealtime()+30000;
            acknowledgeRoute(dest,pending);
            return false;
        }
        JSONObject offer=reply.optJSONObject("routeOffer");
        if(offer==null||offer.length()!=6||android.os.SystemClock.elapsedRealtime()<migrationRetryAt)return false;
        String address=offer.optString("address"),pin=offer.optString("pin"),transport=offer.optString("transport"),receipt=offer.optString("offer");
        int port=offer.optInt("port",-1);
        if(!EmbeddedTargetPolicy.migration(dest.optString("address"),dest.optString("transport",""),address,port,pin,offer.optBoolean("overlay"),transport,receipt))return false;
        migrationRetryAt=android.os.SystemClock.elapsedRealtime()+30000;
        JSONObject candidate=new JSONObject(original).put("address",address).put("port",port).put("pin",pin).put("overlay",true).put("transport","embedded");
        JSONObject response=sendSigned(candidate,new JSONObject().put("kind","session.read").put("routeProbe",receipt));
        if(!receipt.equals(response.optString("routeVerified"))||!original.equals(prefs.getString("target","")))throw new IOException("Candidate private route not verified");
        String updated=candidate.toString(),oldHash=targetHash(original),newHash=targetHash(updated);
        SharedPreferences.Editor edit=prefs.edit().putString("target",updated).putString("pending_route_ack",receipt);
        // Preserve notification cursors for this same device and conversation.
        for(String key:new String[]{"localNoticeBinding","nativeNoticeBinding"}){
            if(oldHash.equals(prefs.getString(key,"")))edit.putString(key,newHash);
        }
        if(!edit.commit())throw new IOException("Private route could not be saved");
        try{acknowledgeRoute(candidate,receipt);}catch(Exception ignored){/* Retry the ACK after the next authenticated read. */}
        return true;
    }
    private void acknowledgeRoute(JSONObject dest,String receipt)throws Exception{
        if(!receipt.matches("[a-zA-Z0-9_-]{43}"))throw new IOException("Invalid private route receipt");
        JSONObject response=sendSigned(dest,new JSONObject().put("kind","session.read").put("routeAck",receipt));
        if(receipt.equals(response.optString("routeAcknowledged")))prefs.edit().remove("pending_route_ack").commit();
    }
    synchronized void replaceDeleted(JSONObject receipt)throws Exception{
        JSONObject dest=new JSONObject(prefs.getString("target",""));
        String next=receipt.getString("replacement");
        if((!receipt.optBoolean("deleted")&&!receipt.optBoolean("switched"))||!dest.getString("session").equals(receipt.getString("previous"))||
            (receipt.optBoolean("deleted")?!next.matches("session-[0-9a-f-]{36}"):(next.isEmpty()||next.length()>256))||next.equals(dest.getString("session")))throw new IOException();
        if(!prefs.edit().putString("target",dest.put("session",next).toString()).commit())throw new IOException();
        changingChat=true;
    }
    synchronized void forget() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        store.deleteEntry(ALIAS);
        tlsFactory=null;tlsPin=null;
        if (!prefs.edit().clear().commit()) throw new IOException();
        MobileLocale.select(null);
    }
}
