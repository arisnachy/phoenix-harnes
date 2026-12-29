package ai.phoenix.mobile;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/** User-initiated foreground capture only, with a bounded in-memory queue. */
final class VoiceCapture {
    interface Listener { void finished(String status); }
    private final Channel channel;
    private final Listener listener;
    private final boolean note;
    private final ArrayBlockingQueue<String> queue=new ArrayBlockingQueue<>(16);
    private final String stream=UUID.randomUUID().toString();
    private volatile boolean recording=true, aborted=false, complete=false;
    private volatile AudioRecord microphone;
    VoiceCapture(Channel channel,Listener listener,boolean note) { this.channel=channel; this.listener=listener; this.note=note; }
    void start() {
        new Thread(this::capture,"phoenix-voice-capture").start();
        new Thread(this::transmit,"phoenix-voice-transmit").start();
    }
    void finish() { recording=false; releaseCapture(); }
    void cancel() { aborted=true; recording=false; releaseCapture(); }
    private void releaseCapture() {
        AudioRecord mic=microphone;
        if(mic!=null) try { mic.stop(); } catch(IllegalStateException ignored) {}
    }
    private void capture() {
        AudioRecord mic=null;
        try {
            int minimum=AudioRecord.getMinBufferSize(16000,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT);
            if(minimum<=0 || !recording) throw new IllegalStateException();
            mic=new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION,16000,AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,Math.max(minimum,32000));
            if(mic.getState()!=AudioRecord.STATE_INITIALIZED || !recording) throw new IllegalStateException();
            microphone=mic;
            mic.startRecording();
            short[] samples=new short[1600];
            int total=0;
            while(recording && !aborted && total<480000) {
                int n=mic.read(samples,0,Math.min(samples.length,480000-total),AudioRecord.READ_BLOCKING);
                if(n<=0) { if(!recording) break; throw new IllegalStateException(); }
                if(aborted) break;
                total+=n;
                if(!queue.offer(VoiceFrameCodec.encode(samples,n),250,TimeUnit.MILLISECONDS)) throw new IllegalStateException();
            }
            java.util.Arrays.fill(samples,(short)0);
        } catch(Exception ex) { aborted=true; }
        finally {
            recording=false; microphone=null;
            if(mic!=null) { try { mic.stop(); } catch(Exception ignored) {} mic.release(); }
            complete=true;
        }
    }
    private JSONObject send(String pcm,int sequence,boolean end) throws Exception {
        return channel.request(new JSONObject().put("kind",note?"voice.note":"voice.frame").put("stream",stream)
            .put("sequence",sequence).put("pcm",pcm).put("end",end));
    }
    private void transmit() {
        String status="Voz cancelada";
        try {
            String pending=null;
            int sequence=0;
            while(!aborted) {
                String value=queue.poll(150,TimeUnit.MILLISECONDS);
                if(value!=null) {
                    if(pending!=null) send(pending,sequence++,false);
                    pending=value;
                } else if(complete && queue.isEmpty()) break;
            }
            if(!aborted && pending!=null) {
                JSONObject result=send(pending,sequence,true);
                status=result.optString("status").equals("queued") ? "Voz enviada" : "No se detectó voz";
            } else { channel.request("voice.cancel",null); }
        } catch(Exception ex) {
            cancel();
            try { channel.request("voice.cancel",null); } catch(Exception ignored) {}
            status="No se pudo enviar la voz";
        } finally { recording=false; queue.clear(); listener.finished(status); }
    }
}
