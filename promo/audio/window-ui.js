const fs=require('fs'),cp=require('child_process'),path=require('path')
process.chdir(path.resolve(__dirname,'..'))
const ff=process.env.FFMPEG_PATH||'ffmpeg'
const archive='out/archive-20261225T075715'
const dir='out/Flow-Window-'+(process.argv[2]||Date.now())
if(!/^out\/Flow-Window-[\w-]+$/.test(dir))throw Error('Invalid version')
fs.mkdirSync(dir)
const run=(...args)=>cp.execFileSync(ff,['-v','error','-n',...args],{stdio:'inherit'})
const spec={drop_002:[.1,.24,1,-4],close_001:[.85,.21,5,-4],confirmation_001:[1.61,.16,5,-3]}
const events=JSON.parse(fs.readFileSync(archive+'/tmp/film-samples.json')).samples.filter(s=>spec[s.file])
const files=['out/Flow-Landing/mix.wav','assets/audio/film/window-kit.wav',...Object.keys(spec).map(n=>archive+'/assets/audio/film/'+n+'.ogg')]
const filters=[],layers=['[0:a]']
// Cancel the exact old PCM layers at their original sample offsets. Only the
// marked intervals change. The music and remaining sound cues stay intact.
events.forEach(({time,file,gain},i)=>{
 const [start,len,trim,db]=spec[file],k=Object.keys(spec).indexOf(file)+2
 const delay='adelay='+Math.round(time*48000)+'S:all=1'
 filters.push('['+k+':a]anull,aresample=48000,aformat=channel_layouts=stereo,volume='+(gain+trim)+'dB,volume=-1,'+delay+'[old'+i+']')
 filters.push('[1:a]atrim=start='+start+':duration='+len+',asetpts=PTS-STARTPTS,highpass=f=185,equalizer=f=360:t=q:w=1:g=-2,volume='+db+'dB,'+delay+'[new'+i+']')
 layers.push('[old'+i+']','[new'+i+']')
})
filters.push(layers.join('')+'amix=inputs='+layers.length+':normalize=0:duration=first[mix]')
run(...files.flatMap(f=>['-i',f]),'-filter_complex',filters.join(';'),'-map','[mix]','-c:a','pcm_s24le',dir+'/mix.wav')
fs.writeFileSync(dir+'/events.json',JSON.stringify({spec,events},null,2))
fs.copyFileSync(__filename,dir+'/window-ui.cjs')
if(process.argv.includes('--audio-only'))process.exit()
for(const ext of ['mp4','webm']){
 const mp4=ext==='mp4'
 run('-i','out/Flow-Landing/ClassNest-Flow-Landing.'+ext,'-i',dir+'/mix.wav','-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a',mp4?'aac':'libopus','-b:a',mp4?'256k':'160k',...(mp4?['-movflags','+faststart']:[]),'-t','199.9',dir+'/ClassNest-Window.'+ext)
}
