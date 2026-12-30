package ai.phoenix.mobile;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.NoiseSuppressor;
import java.util.ArrayDeque;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/** Foreground capture only. In call mode, endpoint local speech and retain bounded pre-roll. */
final class VoiceCapture {
    interface Listener { void finished(String status); }
    private final VoiceTransport channel;
    private final Listener listener;
    private final Runnable onSpeech;
    private final boolean note;
    private final ArrayBlockingQueue<String> queue=new ArrayBlockingQueue<>(310);
    private final String stream=UUID.randomUUID().toString();
    private volatile boolean recording=true, aborted=false, complete=false, userCancelled=false, suppressHostCancel=false;
    private volatile String failure="";
    private volatile AudioRecord microphone;
    private final boolean overlap;
    private final Runnable ready;
    VoiceCapture(VoiceTransport channel,Listener listener,boolean note,boolean overlap,Runnable ready,Runnable onSpeech) {this.overlap=overlap; this.ready=ready; this.channel=channel; this.listener=listener; this.note=note;this.onSpeech=onSpeech; }
    String streamId(){return stream;}
    void start() {
        new Thread(this::capture,"phoenix-voice-capture").start();
        new Thread(this::transmit,"phoenix-voice-transmit").start();
    }
    void finish() { recording=false; releaseCapture(); }
    void cancelWithoutHost(){suppressHostCancel=true;cancel();}
    void cancel() { userCancelled=true;aborted=true;recording=false;releaseCapture(); }
    private void releaseCapture() {
        AudioRecord mic=microphone;
        if(mic!=null) try { mic.stop(); } catch(IllegalStateException ignored) {}
    }
    private void enqueue(String frame)throws InterruptedException {if(!queue.offer(frame,1000,TimeUnit.MILLISECONDS))throw new IllegalStateException("audio backlog");}
    private void capture() {
        AudioRecord mic=null;AcousticEchoCanceler echo=null;NoiseSuppressor noise=null;
        try {
            int minimum=AudioRecord.getMinBufferSize(16000,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT);
            if(minimum<=0 || !recording) throw new IllegalStateException("device");
            mic=new AudioRecord(note?MediaRecorder.AudioSource.VOICE_RECOGNITION:MediaRecorder.AudioSource.VOICE_COMMUNICATION,16000,AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,Math.max(minimum,32000));
            if(mic.getState()!=AudioRecord.STATE_INITIALIZED || !recording) throw new IllegalStateException("microphone");
            microphone=mic;
            if(!note){try{if(AcousticEchoCanceler.isAvailable()){echo=AcousticEchoCanceler.create(mic.getAudioSessionId());if(echo!=null)echo.setEnabled(true);}if(NoiseSuppressor.isAvailable()){noise=NoiseSuppressor.create(mic.getAudioSessionId());if(noise!=null)noise.setEnabled(true);}}catch(Exception ignored){}}
            if(overlap&&(echo==null||!echo.getEnabled()||noise==null||!noise.getEnabled())){
                failure="Interrupción por toque · sin filtro de eco";aborted=true;return;
            }
            mic.startRecording();
            short[] samples=new short[1600];int total=0,calibrated=0;
            VoiceEndpoint endpoint=new VoiceEndpoint(overlap);ArrayDeque<String> preRoll=new ArrayDeque<>();boolean speaking=note;
            while(recording&&!aborted&&total<480000){
                int n=mic.read(samples,0,Math.min(samples.length,480000-total),AudioRecord.READ_BLOCKING);
                if(n<=0){if(!recording)break;throw new IllegalStateException("microphone read");}
                if(aborted)break;
                String pcm=VoiceFrameCodec.encode(samples,n);
                if(note){total+=n;enqueue(pcm);continue;}
                VoiceEndpoint.Decision decision=endpoint.accept(samples,n);
                if(calibrated<6400&&(calibrated+=n)>=6400)ready.run();
                if(decision==VoiceEndpoint.Decision.WAIT){preRoll.addLast(pcm);while(preRoll.size()>4)preRoll.removeFirst();continue;}
                if(decision==VoiceEndpoint.Decision.START){speaking=true;if(onSpeech!=null)onSpeech.run();for(String frame:preRoll)enqueue(frame);total+=preRoll.size()*1600;preRoll.clear();}
                if(speaking){total+=n;enqueue(pcm);}
                if(decision==VoiceEndpoint.Decision.END)break;
            }
            java.util.Arrays.fill(samples,(short)0);preRoll.clear();
        } catch(SecurityException ex){if(!userCancelled){failure="Permiso de micrófono no disponible";aborted=true;}}
        catch(Exception ex){if(!userCancelled){failure="No se pudo capturar el micrófono. Comprueba el permiso y la ruta de audio.";aborted=true;}}
        finally {
            recording=false;microphone=null;if(echo!=null)echo.release();if(noise!=null)noise.release();
            if(mic!=null){try{mic.stop();}catch(Exception ignored){}mic.release();}complete=true;
        }
    }
    private JSONObject send(String pcm,int sequence,boolean end) throws Exception {
        return channel.request(new JSONObject().put("kind",note?"voice.note":"voice.frame").put("stream",stream).put("sequence",sequence).put("pcm",pcm).put("end",end));
    }
    private void transmit() {
        String status="No se detectó voz";boolean sent=false;
        try {
            String pending=null;int sequence=0;
            while(!aborted){
                String value=queue.poll(150,TimeUnit.MILLISECONDS);
                if(value!=null){if(pending!=null){send(pending,sequence++,false);sent=true;}pending=value;}
                else if(complete&&queue.isEmpty())break;
            }
            if(!aborted&&pending!=null){JSONObject result=send(pending,sequence,true);String outcome=result.optString("status");status=outcome.equals("queued")?"Voz enviada":outcome.equals("accepted")&&stream.equals(result.optString("id"))?"Voz en proceso":"No se detectó voz";}
            else if(sent&&!suppressHostCancel)channel.request("voice.cancel",null);
            if(aborted)status=userCancelled?"Micrófono pausado":failure.isEmpty()?"No se pudo capturar la voz":failure;
        }catch(Exception ex){aborted=true;recording=false;releaseCapture();try{if(sent&&!suppressHostCancel)channel.request("voice.cancel",null);}catch(Exception ignored){}status=userCancelled?"Micrófono pausado":"No se pudo enviar la voz. Comprueba la conexión.";}
        finally {recording=false;queue.clear();listener.finished(status);}
    }
}
