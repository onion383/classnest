const fs=require('fs'),cp=require('child_process'),path=require('path')
process.chdir(path.resolve(__dirname,'../tmp'))
const ff=process.env.FFMPEG_PATH||'ffmpeg'
const film='../assets/audio/film/'
const {samples,duration_sec,starts}=JSON.parse(fs.readFileSync('film-samples.json'))
const files=[],filters=[],layers=[]
function src(file){
 let k=files.indexOf(file)
 if(k<0)k=files.push(file)-1
 return '['+k+':a]'
}
function layer(file,at,gain,edit='anull'){
 let id='s'+layers.length
 filters.push(src(file)+edit+',aresample=48000,aformat=channel_layouts=stereo,volume='+gain+'dB,adelay='+Math.round(at*48000)+'S:all=1['+id+']')
 layers.push('['+id+']')
}
const cues=JSON.parse(fs.readFileSync('film-sfx.cues.json')).cues
const marks=cues.filter(c=>c.engine==='whoosh').map(c=>({t:c.model_peak_sec,label:c.label}))
const rolls=[]
layer('film-sfx.wav',0,-1.8)
// The same source for each interaction throughout the film.
const ui={Key:['Key.wav',0],click_003:['click_003.ogg',6],drop_002:['drop_002.ogg',1],close_001:['close_001.ogg',5],confirmation_001:['confirmation_001.ogg',5]}
for(const s of samples){
 const [source,trim]=ui[s.file]
 layer(film+source,s.time,s.gain+trim)
}
const f=fs.readFileSync('../compositions/features.html','utf8')
const first=+f.match(/const FIRST = ([\d.]+)/)[1],step=+f.match(/const STEP = ([\d.]+)/)[1]
const base=starts.features
const hits=[+f.match(/clickAt\(NAV\[0\], ([\d.]+)/)[1],...Array.from({length:10},(_,i)=>first+i*step)]
hits.forEach((t,i)=>layer(film+ui.click_003[0],base+t,-9))
for(const t of [starts.home-.18,starts.home+1.94,starts.features,starts.widget,starts.ai,starts.search,starts.arrange,starts.themes,starts.exports,starts.outro]){
 layer('../assets/audio/transition-soft.wav',t-.53,t===starts.features?1:-3,'asetrate=39360,aresample=48000,highpass=f=42,lowpass=f=310,bass=g=3:f=106,afade=out:st=0.54:d=0.067')
}
// Air rises to the speed maximum. Preserve the first clicks of the approved mix.
hits.slice(1).forEach(t=>rolls.push({t:base+t+.22,label:'功能横移'}))
for(const {t,label} of [...marks,...rolls]){
 if(label.includes('章节'))continue
 const quick=label.includes('横移'), speed=quick?1.48:1
 const gain=label==='功能横移'?1:quick?4:6
 layer('../assets/audio/whoosh-fast.wav',t-.32/speed,gain,'asetrate='+Math.round(48000*speed)+',aresample=48000,afade=out:st='+(0.31/speed)+':d='+(0.028/speed))
 if(label.includes('标题')) layer(film+'click_001.ogg',t+(quick?.19:.22),-11)
}
require('./score.js')({ff,marks:[...marks,...samples.map(s=>({t:s.time,label:'操作'}))],starts,duration_sec})
layer('score.wav',0,0)
filters.push(layers.join('')+'amix=inputs='+layers.length+':normalize=0:duration=longest,apad,atrim=duration='+duration_sec+',alimiter=limit=0.86:level=0:latency=1,afade=out:st='+(duration_sec-.7)+':d=0.7[mix]')
cp.execFileSync(ff,['-v','error','-y',...files.flatMap(p=>['-i',p]),'-filter_complex',filters.join(';'),'-map','[mix]','-c:a','pcm_s24le','film-mix.wav'],{stdio:'inherit'})
