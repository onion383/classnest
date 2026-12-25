const fs=require('fs'),cp=require('child_process'),path=require('path')
process.chdir(path.resolve(__dirname,'..'))
const ff=process.env.FFMPEG_PATH||'ffmpeg',python=process.env.PYTHON_PATH||'python'
const html=fs.readFileSync('index.html','utf8')
const scene=id=>Number(html.match(new RegExp('id="'+id+'"[^>]*data-start="([0-9.]+)"'))?.[1])
const t=scene('security'),d=scene('exports')-t
if(t!==162.9||Math.abs(d-6.5)>.001||scene('outro')!==194.4)throw Error('Review the 09 edit before using another timeline')
const dir='out/Security-'+(process.argv[2]||Date.now())
if(!/^out\/Security-[\w-]+$/.test(dir))throw Error(dir)
fs.mkdirSync(dir)
const run=(exe,...args)=>cp.execFileSync(exe,args,{stdio:'inherit'})
// Local cue sheet has a one second handle ahead of the picture cut.
const actions=[
 {action:'match_cut',at_sec:7.5,duration_sec:.48,gain_db:-6,label:'导出切入'},
 {action:'soft_click',at_sec:7.82,gain_db:-10,label:'导出标题浮现'},
 {action:'whoosh',at_sec:2.3,duration_sec:.55,peak_at_sec:2.575,gain_db:-2,label:'标题上移'},
 {action:'soft_click',at_sec:2.85,gain_db:-7,label:'截图落位'},
 ...[2.28,3.12,4.02,4.92].map((at,i)=>({action:'release',at_sec:1+at,gain_db:-10,label:'悬停 '+(i+1)}))]
fs.writeFileSync(dir+'/actions.json',JSON.stringify({duration_sec:8.25,seed:42,actions:actions.sort((a,b)=>a.at_sec-b.at_sec)},null,2))
run(python,'-B','-X','utf8',path.join(require('os').homedir(),'.codex/skills/shouzhuo-sfx/scripts/render_sfx.py'),dir+'/actions.json','--out',dir+'/sfx.wav')
const files=['out/Official/ClassNest-Mix.wav','assets/audio/pace/Pace.wav',dir+'/sfx.wav','assets/audio/transition-soft.wav','assets/audio/whoosh-fast.wav','out/archive-20261225T075715/tmp/pace-bed.wav']
const filters=[
 '[0:a]atrim=end=163.915,afade=out:st=163.62:d=0.295:curve=qsin[first]',
 '[0:a]atrim=start=163.62,asetpts=PTS-STARTPTS,afade=in:d=0.295:curve=qsin,adelay=170120:all=1[last]',
 '[1:a]atrim=start=2.4:duration=6.795,asetpts=PTS-STARTPTS,treble=g=-1:f=1800,volume=-5dB,afade=in:d=0.295:curve=qsin,afade=out:st=6.5:d=0.295:curve=qsin,adelay=163620:all=1[bed]',
 '[2:a]volume=-1.8dB,adelay=161900:all=1[sfx]',
 '[3:a]asetrate=39360,aresample=48000,highpass=f=42,lowpass=f=310,bass=g=3:f=106,afade=out:st=0.54:d=0.067,volume=-3dB,adelay=168870:all=1[bass]',
 '[4:a]aresample=48000,volume=6dB,afade=out:st=0.31:d=0.028,adelay=164155:all=1[air]',
 '[5:a]atempo=0.929,atrim=start=0.45:duration=7.14,asetpts=PTS-STARTPTS,highpass=f=420,treble=g=-3:f=3800,volume=-11.6dB,afade=in:d=0.55,afade=out:st=6.46:d=0.68,adelay=163475:all=1[pulse]',
 '[first][last][bed][sfx][bass][air][pulse]amix=inputs=7:normalize=0:duration=longest,atrim=end_sample=9907200[mix]']
run(ff,'-v','error','-n',...files.flatMap(f=>['-i',f]),'-filter_complex',filters.join(';'),'-map','[mix]','-c:a','pcm_s24le',dir+'/ClassNest-Mix.wav')
fs.copyFileSync(__filename,dir+'/security.cjs')
