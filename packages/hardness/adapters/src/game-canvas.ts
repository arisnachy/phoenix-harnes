/** Offline Canvas runtime. Inserted only into games that request it explicitly. */
export const canvasRuntime = `<script data-phoenix-canvas="1">
(() => {
  'use strict';
  function stage(canvas,w,h,update,draw) {
    const ctx=canvas.getContext('2d');
    const step=1/60, particles=[];
    let previous,acc=0,raf,disposed=false,time=0;
    function resize(){
      const dpr=Math.min(2,window.devicePixelRatio||1);
      const scale=Math.min(innerWidth/w,innerHeight/h);
      canvas.style.width=w*scale+'px';
      canvas.style.height=h*scale+'px';
      canvas.width=Math.max(1,Math.round(w*scale*dpr));
      canvas.height=Math.max(1,Math.round(h*scale*dpr));
      ctx.setTransform(canvas.width/w,0,0,canvas.height/h,0,0);
    }
    function point(e){
      const b=canvas.getBoundingClientRect();
      return [(e.clientX-b.left)*w/b.width,(e.clientY-b.top)*h/b.height];
    }
    function layer(speed,offset,width,paint){
      if(!Number.isFinite(width)||width<1||!Number.isFinite(offset*speed))return;
      const first=-((offset*speed%width+width)%width);
      for(let x=first;x<w;x+=width){
        ctx.save();ctx.translate(x,0);paint(ctx);ctx.restore();
      }
    }
    function burst(x,y,color,count=14){
      for(let i=0;i<count&&particles.length<320;i++){
        const angle=Math.random()*Math.PI*2,v=45+Math.random()*145;
        particles.push({x,y,color,vx:Math.cos(angle)*v,vy:Math.sin(angle)*v,life:1});
      }
    }
    function glow(x,y,r,color){
      const gradient=ctx.createRadialGradient(x,y,0,x,y,r);
      gradient.addColorStop(0,color);gradient.addColorStop(1,'transparent');
      ctx.save();ctx.globalCompositeOperation='lighter';ctx.fillStyle=gradient;
      ctx.fillRect(x-r,y-r,r*2,r*2);ctx.restore();
    }
    function frame(now){
      if(disposed||document.hidden)return;
      acc+=previous===undefined?0:Math.min(.1,(now-previous)/1000);
      previous=now;
      while(acc>=step){
        update(step,api);if(disposed)return;
        time+=step;acc-=step;
        for(let i=particles.length-1;i>=0;i--){
          const p=particles[i];p.life-=step*1.9;
          if(p.life<=0){particles.splice(i,1);continue}
          p.x+=p.vx*step;p.y+=p.vy*step;p.vy+=160*step;
        }
      }
      ctx.clearRect(0,0,w,h);ctx.save();draw(ctx,time,api);ctx.restore();
      ctx.save();
      for(const p of particles){
        ctx.globalAlpha=p.life;ctx.fillStyle=p.color;ctx.beginPath();
        ctx.arc(p.x,p.y,p.life*3,0,Math.PI*2);ctx.fill();
      }
      ctx.restore();
      if(!disposed)raf=requestAnimationFrame(frame);
    }
    function visibility(){
      cancelAnimationFrame(raf);previous=undefined;
      if(!document.hidden&&!disposed)raf=requestAnimationFrame(frame);
    }
    function destroy(){
      disposed=true;cancelAnimationFrame(raf);
      removeEventListener('resize',resize);
      document.removeEventListener('visibilitychange',visibility);
    }
    const api={burst,glow,layer,point,destroy};
    resize();addEventListener('resize',resize);
    document.addEventListener('visibilitychange',visibility);visibility();
    return api;
  }
  window.Phoenix2D=Object.freeze({stage});
})();
</script>`
