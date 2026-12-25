const fs=require('fs'),cp=require('child_process'),path=require('path')
process.chdir(path.resolve(__dirname,'..'))
const ff=process.env.FFMPEG_PATH||'ffmpeg'
const name=process.argv[2]||'Flow-Coda-'+Date.now()
if(!/^[a-zA-Z0-9_-]+$/.test(name))throw Error('Invalid output name')
const dir='out/'+name
fs.mkdirSync(dir)
const run=(...args)=>cp.execFileSync(ff,['-v','error','-n',...args],{stdio:'inherit'})
const src='out/archive-20261225T075715'
const file=f=>src+'/'+f
const inputs=['tmp/Flow-original.wav','assets/audio/pace/Pace.wav','assets/audio/film/Reprise.wav','tmp/film-sfx.wav','assets/audio/film/click_003.ogg','assets/audio/whoosh-fast.wav','tmp/pace-bed.wav']
const filters=[
 '[0:a]atrim=end=188.34,afade=out:st=187.9:d=0.44[flow]',
 '[1:a]atrim=start=2.295:end=10.92,asetpts=PTS-STARTPTS,volume=-4.1dB,afade=in:d=0.78:curve=qsin,afade=out:st=6.42:d=2.18:curve=hsin[pace]',
 '[2:a]atrim=start=149.0,asetpts=PTS-STARTPTS,volume=-4.5dB,afade=in:d=1.64:curve=qsin,adelay=6840:all=1[end]',
 '[6:a]atempo=0.93564,treble=g=-3:f=1800,atrim=start=0.215:end=3.3,asetpts=PTS-STARTPTS,volume=-8.8dB,afade=in:d=0.21,afade=out:st=0.21:d=2.78:curve=hsin,adelay=215:all=1[bridge]',
 '[3:a]atrim=start=187.9,asetpts=PTS-STARTPTS,volume=-2.8dB,afade=in:d=0.38[sfx]'
]
const parts=['pace','end','sfx','bridge']
function event(i,t,edit){
 const id='e'+parts.length
 filters.push('['+i+':a]'+edit+',aresample=48000,adelay='+Math.round((t-187.9)*48000)+'S:all=1['+id+']')
 parts.push(id)
}
const read=f=>JSON.parse(fs.readFileSync(file('tmp/'+f+'.json'),'utf8'))
for(const s of read('film-samples').samples.filter(x=>x.time>=187.9))event(4,s.time,'volume=-6dB')
for(const c of read('film-sfx.cues').cues.filter(x=>x.action==='whoosh'&&x.at_sec>187.9))event(5,c.model_peak_sec-.32,'volume=6dB,afade=out:st=0.31:d=0.028')
filters.push(parts.map(id=>'['+id+']').join('')+'amix=inputs='+parts.length+':normalize=0,atrim=end=12,afade=out:st=11.15:d=0.85,adelay=187900:all=1[tail]',
 '[flow][tail]amix=inputs=2:normalize=0,atrim=end=199.9[mix]')
const wav=dir+'/mix.wav'
run(...inputs.flatMap(x=>['-i',file(x)]),'-filter_complex',filters.join(';'),'-map','[mix]','-c:a','pcm_s24le',wav)
fs.copyFileSync(__filename,dir+'/flow-coda.cjs')
if(process.argv.includes('--audio-only'))process.exit()
for(const ext of ['mp4','webm']){
 const mp4=ext==='mp4'
 run('-i',file((mp4?'out':'tmp')+'/ClassNest-Pace-Flow.'+ext),'-i',wav,'-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a',mp4?'aac':'libopus','-b:a',mp4?'256k':'160k',...(mp4?['-movflags','+faststart']:[]),'-t','199.9',dir+'/ClassNest-'+name+'.'+ext)
}

