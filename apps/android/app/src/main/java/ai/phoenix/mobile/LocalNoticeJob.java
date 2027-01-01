package ai.phoenix.mobile;

import android.app.job.*;
import android.os.*;

/** OS-managed deferred check if the user-enabled direct messaging service is absent. */
public final class LocalNoticeJob extends JobService {
    private volatile JobParameters running;
    @Override public boolean onStartJob(JobParameters params){
        EmbeddedTailnet.initialize(this);
        if(LocalNoticeService.running()||!LocalNoticeService.enabled(LocalNoticeService.prefs(this)))return false;
        running=params;
        new Thread(()->{
            LocalNoticeService.PollResult result=LocalNoticeService.pollOnce(this,()->running==params&&!LocalNoticeService.running());
            new Handler(Looper.getMainLooper()).post(()->{
                if(running!=params)return;running=null;jobFinished(params,result==LocalNoticeService.PollResult.RETRY||result==LocalNoticeService.PollResult.REJECTED);
            });
        },"phoenix-private-notice-fallback").start();return true;
    }
    @Override public boolean onStopJob(JobParameters params){
        if(running==params)running=null;return LocalNoticeService.enabled(LocalNoticeService.prefs(this));
    }
}
