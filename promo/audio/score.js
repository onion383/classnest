const fs=require('fs'),cp=require('child_process')
module.exports=({ff,marks,starts:s,duration_sec})=>{
 const rate=48000, out=new Float32Array(Math.round(duration_sec*rate)*2)
 // Only composition starts may change the musical source. Embedded
 // recordings, title rolls and clicks drive the mix envelope below.
 const src={I:'pace/PaceMix',P:'pace/Pace',S:'film/Single',R:'film/Reprise'}
 const edit=[
  [s.launch,'I',0,20.9,-.7],
  [s.widget,'S',0,12.02,-5.4],
  [s.ai,'R',0,117.7,-4.3],
  [s.themes,'P',6.7,20.54,-4.9],
  [s.exports,'R',117.7,154.7,-4.1]
 ]
 const cuts=new Set(Object.values(s))
 if(edit.some(([t])=>!cuts.has(t)))throw Error('Music cut outside a composition boundary')
 for(const [i,[at,key,a,b,db]] of edit.entries()){
  const length=(edit[i+1]?.[0]??duration_sec)-at, speed=(b-a)/length
  if(speed<.85||speed>1.16)throw Error('Review music cut '+i)
  const eq={S:',equalizer=f=820:t=q:w=0.96:g=-7,treble=g=-4:f=2600',R:',equalizer=f=240:t=q:w=1:g=-1.8',P:',treble=g=-2:f=3000'}
  const filter=(Math.abs(speed-1)>.004?'atempo='+speed+',':'')+'aresample=48000'+(eq[key]||'')
  const bytes=cp.execFileSync(ff,['-v','error','-ss',String(a),'-t',String(b-a+.74),'-i','../assets/audio/'+src[key]+'.wav','-af',filter,'-ac','2','-f','f32le','pipe:1'],{maxBuffer:64*1024*1024})
  const data=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.length/4)
  const start=Math.round(at*rate), frames=Math.min(data.length/2,Math.round((length+.48)*rate))
  const gain=10**(db/20)
  // Carry the outgoing audio past the picture cut. The approved intro
  // already fades early, so bring the next pickup forward beneath it.
  const pickup=key==='S'&&at===s.widget?Math.round(.257*rate):0
  const fadeIn=key==='I'?.035:pickup?.26:.48
  const fadeOut=pickup?.23:.48
  for(let j=0;j<frames;j++){
   const level=gain*Math.sin(Math.PI/2*Math.min(1,j/(rate*fadeIn),(frames-j)/(rate*fadeOut)))
   for(let c=0;c<2;c++)if(start+j-pickup<out.length/2)out[2*(start+j-pickup)+c]+=data[2*j+c]*level
  }
 }
 // Let visible interactions briefly rise above the music. Combine adjacent
 // attenuation curves by minimum gain so rapid clicks never mute a phrase.
 const envelope=new Float32Array(out.length/2).fill(1)
 for(const {t,label} of marks){
  const depth=label==='操作'?.28:label.includes('章节')?.34:.42
  for(let k=-9600;k<15360;k++){
   const j=2*(Math.round(t*rate)+k), gain=1-depth*Math.cos(Math.PI*.5*k/(k<0?9600:15360))**2
   envelope[j/2]=Math.min(envelope[j/2],gain)
  }
 }
 for(let i=0;i<envelope.length;i++){
  const t=i/rate
  // Ease down under the AI and export demonstrations without restarting music.
  const ease=x=>.5-.5*Math.cos(Math.PI*Math.max(0,Math.min(1,x)))
  const g=envelope[i]*(1-.19*ease(t-s.ai+.4)*(1-ease(t-s.search+.4))-.16*ease(t-s.exports+.4)*(1-ease(t-s.outro+.4)))
  out[2*i]*=g;out[2*i+1]*=g
 }
 cp.execFileSync(ff,['-y','-v','error','-f','f32le','-ar','48000','-ac','2','-i','pipe:0','-c:a','pcm_s24le','score.wav'],{input:Buffer.from(out.buffer)})
 fs.writeFileSync('score-edits.json',JSON.stringify(edit,null,2))
}

