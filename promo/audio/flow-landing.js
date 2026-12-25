const fs=require('fs'),cp=require('child_process'),path=require('path')
process.chdir(path.resolve(__dirname,'..'))
const ff=process.env.FFMPEG_PATH||'ffmpeg'
const name=process.argv[2]||'Flow-Landing-'+Date.now()
if(!/^[a-zA-Z0-9_-]+$/.test(name))throw Error('Invalid output name')
const dir='out/'+name
fs.mkdirSync(dir)
const run=(...args)=>cp.execFileSync(ff,['-v','error','-n',...args],{stdio:'inherit'})
const src='out/archive-20261225T075715'
const file=f=>src+'/'+f
const inputs=['tmp/Flow-original.wav','tmp/film-sfx.wav','assets/audio/film/click_003.ogg','assets/audio/whoosh-fast.wav'].map(file)
inputs.push('assets/audio/film/FlowLanding.wav')
// Match Flow's next attack at 188.005 s. Carry the new take through its own final chord.
const filters=[
 '[0:a]atrim=end=188.065,afade=out:st=187.925:d=0.14:curve=qsin[flow]',
 '[4:a]atempo=0.972,asetpts=N/SR/TB,volume=-5.6dB,volume=1+0.19*clip((t-3.7)\\,0\\,1):eval=frame,treble=g=-1.8:f=2800,afade=in:d=0.13:curve=qsin,adelay=100:all=1[music]',
 '[1:a]atrim=start=187.9,asetpts=PTS-STARTPTS,volume=-1.8dB,afade=in:d=0.165[sfx]'
]
const parts=['music','sfx']
function event(i,t,edit){
 const id='e'+parts.length
 filters.push('['+i+':a]'+edit+',aresample=48000,adelay='+Math.round((t-187.9)*48000)+'S:all=1['+id+']')
 parts.push(id)
}
const read=f=>JSON.parse(fs.readFileSync(file('tmp/'+f+'.json'),'utf8'))
for(const s of read('film-samples').samples.filter(x=>x.time>=187.9))event(2,s.time,'volume=-6dB')
for(const c of read('film-sfx.cues').cues.filter(x=>x.action==='whoosh'&&x.at_sec>187.9))event(3,c.model_peak_sec-.32,'volume=6dB,afade=out:st=0.31:d=0.028')
filters.push(parts.map(id=>'['+id+']').join('')+'amix=inputs='+parts.length+':normalize=0,asetpts=N/SR/TB,apad,atrim=end_sample=576000,afade=out:st=11.15:d=0.85,adelay=187900:all=1[tail]',
 '[flow][tail]amix=inputs=2:normalize=0,asetpts=N/SR/TB,apad,atrim=end_sample=9595200[mix]')
const wav=dir+'/mix.wav'
run(...inputs.flatMap(x=>['-i',x]),'-filter_complex',filters.join(';'),'-map','[mix]','-c:a','pcm_s24le',wav)
fs.copyFileSync(__filename,dir+'/flow-landing.cjs')
if(process.argv.includes('--audio-only'))process.exit()
for(const ext of ['mp4','webm']){
 const mp4=ext==='mp4'
 run('-i',file((mp4?'out':'tmp')+'/ClassNest-Pace-Flow.'+ext),'-i',wav,'-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a',mp4?'aac':'libopus','-b:a',mp4?'256k':'160k',...(mp4?['-movflags','+faststart']:[]),'-t','199.9',dir+'/ClassNest-'+name+'.'+ext)
}

