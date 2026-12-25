// Lightweight, entirely local video cues. No inference model, external assets, or network.
export const FULL_REGION=Object.freeze({x:0,y:0,width:1,height:1});
export const BALL_COLORS=Object.freeze({'yellow-green':'Yellow / green',orange:'Orange',white:'White',off:'Motion only (ignore ball colour)'});
export const BEFORE_MS=260;
export const AFTER_MS=190;
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
export function normalizeRegion(region){
  if(!region||!['x','y','width','height'].every(k=>Number.isFinite(region[k])))return {...FULL_REGION};
  const x=clamp(region.x,0,.82),y=clamp(region.y,0,.82),width=clamp(region.width,.18,1-x),height=clamp(region.height,.18,1-y);
  return {x,y,width,height};
}
export function validBallColor(color){return Object.prototype.hasOwnProperty.call(BALL_COLORS,color)}
function ballPixel(r,g,b,color){
  if(color==='yellow-green')return g>115&&r>76&&g-b>39&&r-b>24&&g>=r*.83&&b<g*.77;
  if(color==='orange')return r>135&&g>65&&r-g>25&&g-b>23&&b<r*.64;
  if(color==='white')return Math.min(r,g,b)>188&&Math.max(r,g,b)-Math.min(r,g,b)<30;
  return false;
}
const uncertain=(at,reason)=>({at,reliable:false,motion:false,ball:false,reason,ratio:0});
// Pure pixel sampler, independently testable using synthetic frames. The only state is the
// previous reduced grayscale frame and one short-lived colour candidate.
export class MotionAnalyzer{
  constructor(width,height,color='yellow-green'){
    this.width=width;this.height=height;this.color=validBallColor(color)?color:'yellow-green';
    this.prev=null;this.lastAt=-Infinity;this.lastBall=null;
  }
  sample(rgba,at){
    const w=this.width,h=this.height,n=w*h;
    if(!rgba||rgba.length!==n*4||!Number.isFinite(at))return uncertain(at,'No camera frame');
    const luma=new Uint8Array(n);
    let mean=0,shift=0;
    for(let i=0,p=0;i<n;i++,p+=4){
      const value=(77*rgba[p]+150*rgba[p+1]+29*rgba[p+2])>>8;
      luma[i]=value;mean+=value;if(this.prev)shift+=value-this.prev[i];
    }
    mean/=n;shift/=n;
    const before=this.prev,elapsed=at-this.lastAt;
    this.prev=luma;this.lastAt=at;
    if(!before||elapsed>550||elapsed<=0){this.lastBall=null;return uncertain(at,'Calibrating camera')}
    if(mean<22||mean>239||Math.abs(shift)>25){this.lastBall=null;return uncertain(at,'Lighting changed or frame is too dark/bright')}
    const cols=8,rows=6,tiles=new Uint16Array(cols*rows),colorTiles=new Uint16Array(cols*rows);
    let changed=0,peak=0,colorPixels=0,sx=0,sy=0,x0=w,y0=h,x1=0,y1=0;
    const threshold=18;
    for(let y=0;y<h;y++){
      const row=Math.min(rows-1,Math.floor(y*rows/h))*cols;
      for(let x=0;x<w;x++){
        const i=y*w+x,p=i*4,d=Math.abs(luma[i]-before[i]-shift);
        if(d<threshold)continue;
        changed++;
        const tile=row+Math.min(cols-1,Math.floor(x*cols/w));
        if(++tiles[tile]>peak)peak=tiles[tile];
        if(ballPixel(rgba[p],rgba[p+1],rgba[p+2],this.color)){
          colorPixels++;colorTiles[tile]++;sx+=x;sy+=y;
          x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
        }
      }
    }
    const fraction=changed/n,areaPerTile=n/(cols*rows);
    const activeTiles=tiles.reduce((sum,count)=>sum+(count>=Math.max(5,areaPerTile*.07)?1:0),0);
    // A pan, shake, broad shadow or abrupt exposure change is ambiguous. Never use it
    // as positive confirmation; fusion falls back to audio rather than dropping hits.
    if(fraction>.34||(activeTiles>=cols*rows*.75&&fraction>.075)){
      this.lastBall=null;return uncertain(at,'Camera moved or broad scene change');
    }
    const coloredTiles=colorTiles.reduce((sum,count)=>sum+(count>0?1:0),0);
    const candidate=colorPixels>=1&&colorPixels<=Math.max(10,n*.0012)&&coloredTiles<=3&&
      (x1-x0)<=Math.max(5,w*.075)&&(y1-y0)<=Math.max(5,h*.10);
    let ball=false;
    if(candidate){
      const point={x:sx/colorPixels,y:sy/colorPixels,at};
      if(this.lastBall&&at-this.lastBall.at<=300){
        const travel=Math.hypot(point.x-this.lastBall.x,point.y-this.lastBall.y);
        ball=travel>=1.25&&travel<=Math.hypot(w,h)*.8;
      }
      this.lastBall=point;
    }else if(this.lastBall&&at-this.lastBall.at>300)this.lastBall=null;
    // A localized pocket of changing pixels is enough to corroborate an audio impulse;
    // no attempt is made to infer an actual paddle contact or distinguish ball bounces.
    const motion=changed>=Math.max(7,n*.00045)&&peak>=3;
    return {at,reliable:true,motion:motion||ball,ball,ratio:fraction,
      reason:ball?'Small moving ball-colour candidate':motion?'Localized court motion':'Court appears still'};
  }
}

// Video frames are sampled at most about 12 fps at a reduced resolution. The live video
// remains in its original recording resolution. Canvas data never leaves this module.
export class CameraVision{
  constructor({region=FULL_REGION,color='yellow-green'}={}){
    this.region=normalizeRegion(region);this.color=validBallColor(color)?color:'yellow-green';
    this.reset();
  }
  reset(){this.analyzer=null;this.canvas=null;this.ctx=null;this.lastAttempt=-Infinity;this.lastMediaTime=null;this.failed=false}
  setRegion(region){this.region=normalizeRegion(region);this.reset()}
  sample(video,at){
    if(this.failed)return null;
    if(at-this.lastAttempt<82)return null;
    this.lastAttempt=at;
    if(!video||video.readyState<2||!video.videoWidth||!video.videoHeight)return null;
    const mediaTime=video.currentTime;
    if(Number.isFinite(mediaTime)&&mediaTime===this.lastMediaTime)return null;
    if(Number.isFinite(mediaTime))this.lastMediaTime=mediaTime;
    const region=this.region,vw=video.videoWidth,vh=video.videoHeight;
    const sw=Math.max(1,vw*region.width),sh=Math.max(1,vh*region.height);
    const scale=Math.min(192/sw,192/sh);
    const w=Math.max(32,Math.round(sw*scale)),h=Math.max(32,Math.round(sh*scale));
    try{
      if(!this.canvas||this.canvas.width!==w||this.canvas.height!==h){
        this.canvas=document.createElement('canvas');this.canvas.width=w;this.canvas.height=h;
        this.ctx=this.canvas.getContext('2d',{willReadFrequently:true});
        if(!this.ctx)throw Error('Canvas is not available');
        this.analyzer=new MotionAnalyzer(w,h,this.color);
      }
      this.ctx.drawImage(video,vw*region.x,vh*region.y,sw,sh,0,0,w,h);
      const rgba=this.ctx.getImageData(0,0,w,h).data;
      return this.analyzer.sample(rgba,at);
    }catch{
      this.failed=true;
      return uncertain(at,'Video analysis unavailable');
    }
  }
}

// A real audio transient is always required. Visual motion can support a candidate,
// but never creates a hit on its own. Reject only with reliable still frames both
// before and after the impulse. Missing, shaky or stale frames degrade to audio-only.
export function assessAudio(at,frames,enabled=true){
  if(!enabled)return {accept:true,kind:'audio',reason:'Audio only'};
  const near=frames.filter(f=>Number.isFinite(f.at)&&f.at>=at-BEFORE_MS&&f.at<=at+AFTER_MS);
  const reliable=near.filter(f=>f.reliable);
  if(reliable.some(f=>f.ball))return {accept:true,kind:'ball',reason:'Moving ball-colour candidate near sound'};
  if(reliable.some(f=>f.motion))return {accept:true,kind:'motion',reason:'Court movement near sound'};
  const bracket=reliable.some(f=>f.at<=at&&at-f.at<=BEFORE_MS)&&reliable.some(f=>f.at>=at&&f.at-at<=AFTER_MS);
  if(reliable.length>=2&&bracket&&!near.some(f=>!f.reliable))return {accept:false,kind:'ignored',reason:'Sound without visible court movement'};
  return {accept:true,kind:'fallback',reason:'Video evidence unavailable or uncertain'};
}
