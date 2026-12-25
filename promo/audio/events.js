const fs=require('fs'),path=require('path')
process.chdir(path.resolve(__dirname,'..'))
fs.mkdirSync('tmp',{recursive:true})
const read=f=>fs.readFileSync(f,'utf8')
const scenes={},clips={},actions=[],samples=[]
const attrs=s=>Object.fromEntries([...s.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],m[2]]))
for(const [div] of read('index.html').matchAll(/<div [^>]*data-composition-src[^>]*>/g)){
 const a=attrs(div),source=read(a['data-composition-src']),start=+a['data-start'],duration=+a['data-duration']
 scenes[a.id]={start,duration,source}
 for(const [tag] of source.matchAll(/<video[^>]*>/g)){
 const v=attrs(tag)
 clips[v.id]={start:start+(+v['data-start']),media:+v['data-media-start']||0,length:+v['data-duration'],src:v.src}
 }
}
const sec=t=>Math.round(t*60)/60
function synth(action,t,label,gain_db=-6,extra={}){
 actions.push({action,at_sec:+sec(t).toFixed(5),label,gain_db,...extra})
}
function sample(t,file,label,gain=-13){
 samples.push({time:+sec(t).toFixed(5),file,label,gain})
}
const offsets={widget:'桌面工具',ai:'AI 助手',search:'全局搜索',arrange:'智能排表',themes:'主题',exports:'导出',outro:'片尾'}
for(const [id,label] of Object.entries(offsets)){
 const {start:t}=scenes[id]
 synth('match_cut',t,label+' · 章节切入',-5,{duration_sec:.48,direction:'ltr'})
 if(id!=='outro')synth('soft_click',t+.32,label+' · 标题落位',-9)
}
const click=(t,name)=>sample(t,'click_003',name,-12)
const close=(t,name)=>sample(t,'close_001',name,-20)
function sweep(t,len,label){synth('whoosh',t,label,-7,{duration_sec:len,easing:'ease-in-out',direction:'rtl',peak_at_sec:t+len*.5})}
const w=scenes.widget.start
sweep(w+.85,.6,'桌面挂件展开')
for(const x of [2.7,3.18,6.57,7.52,8.01])synth('soft_click',w+x,'工具标记与面板',-10)
sweep(w+5.69,.56,'进入工具箱')
// Title motion: midpoint of power3.inOut, early attack of power3.out,
// or the flash peak for power2.in zooms. All offsets are local to a scene.
function move(id,offset,len,peak,name,level=-1,direction='rtl'){
 const t=scenes[id].start+offset
 synth('whoosh',t,name,level,{duration_sec:len,peak_at_sec:+sec(t+peak).toFixed(5),direction,easing:'ease-in-out'})
}
move('features',1.5,.82,.41,'功能标题下移')
for(const id of ['ai','arrange','exports'])move(id,1.4,.55,.275,id+' 标题上移')
move('search',1.5,.85,.425,'搜索标题下移')
sweep(scenes.search.start+2.2,.7,'搜索胶囊扩散')
move('themes',1.6,.8,.4,'主题标题上移')
const nums=(id,re)=>Array.from(scenes[id].source.matchAll(re),m=>Number(m[1])+Number(m[2]))
for(const at of nums('ai',/\{ t: ([\d.]+),\s+dur: ([\d.]+),/g).slice(0,-1))
 move('ai',at,.48,.15,'AI 小标题横移',-2)
for(const at of nums('exports',/\{ t: ([\d.]+),\s+dur: ([\d.]+),/g))
 move('exports',at,.75,.63,'导出标题放大',0,'ltr')
sweep(scenes.exports.start+20.3,.6,'导出格式卡片展开')
move('arrange',19.97,.48,.15,'排表标题横移',-2)
move('arrange',21.5,.32,.1,'排表标题横移',-3)
for(const [id,v] of Object.entries(clips)){
 if(!v.src)continue
 synth('soft_click',v.start+.1,v.src+' · 录屏入场',-8)
}
// Visible UI changes in the mounted recording, seconds in the file as encoded.
// Never double-apply the 2x speed of pre-rendered clips.
function embedded(id,events){
 const clip=clips[id]
 if(!clip)throw Error(id)
 for(const [local,label,kind,keys] of events){
 const x=local-clip.media,t=clip.start+x
 if(x<0||x>=clip.length)continue
 const title=id+' '+label
 if(kind==='hide')close(t,title)
 else if(kind==='done')sample(t,'confirmation_001',title,-22)
 else if(kind==='type')keys.forEach(dt=>{if(x+dt<clip.length)sample(t+dt,'Key',title,8)})
 else if(kind==='open')sample(t,'drop_002',title,-17)
 else click(t,title)
 }
}
embedded('ai-v1',[[1.13,'设置选项'],[4.2,'切换配置'],[5.07,'进入对话','open'],[6.32,'输入问题','type',[0,.14,.26]],[6.94,'发送']])
embedded('ai-v2',[[1.73,'唤出侧窗','open'],[2.68,'侧窗输入','type',[0,.12]],[3.2,'发送'],[7.67,'表格出现','open'],[11.47,'关闭侧窗','hide']])
embedded('ai-v3',[[1.33,'选取文件','open'],[1.87,'文件选择'],[2.6,'确认附件'],[4.13,'打开预览','open'],[7.13,'返回对话','hide'],[7.67,'附件说明输入','type',[0,.13,.25]],[8.46,'发送附件'],[13.2,'图表呈现','done']])
embedded('ai-v4',[[.67,'权限弹窗','open'],[2.87,'输入指令','type',[0,.14,.31]],[3.77,'打开选择器','open'],[4.6,'进入表格'],[6.67,'确认弹窗','open'],[7.28,'返回对话','hide'],[9.53,'查看数据'],[12.93,'返回对话','hide']])

embedded('se-film',[[1.33,'打开搜索','open'],[2.29,'输入','type',[0,0.15,0.34,0.51,0.85]],[5.67,'跳到设置'],[10.07,'再次搜索','open'],[11.12,'输入','type',[0,0.13,0.29,0.52,0.77,1.01]],[14.07,'定位记录'],[16.6,'再次搜索','open'],[17.84,'输入','type',[0,0.15,0.45,0.59,1.03]],[20.33,'切到名单'],[22.73,'搜索浮层','open'],[23.24,'输入','type',[0,0.2,0.36,0.68,0.92]],[27.53,'查看统计']])
embedded('ar-v2',[[1.07,'值日排表弹窗','open'],[2.4,'编辑条件'],[5.07,'添加条件'],[8.47,'选择项目'],[12.2,'切换选项'],[16.8,'显示排表结果','done']])
for(const x of [20,21.5])synth('soft_click',scenes.arrange.start+x,'排表示例切换',-8)
for(const m of scenes.themes.source.matchAll(/clickAt\(P\d,\s*([\d.]+)\)/g)){
 const t=scenes.themes.start+Number(m[1])
 click(t,'切换主题')
 if(+m[1]>=9)sweep(t+.26,.82,'日夜转换')
}
embedded('ex-v1',[[.4,'单表选项'],[1.87,'保存框','open'],[3.13,'单表结果','done']])
embedded('ex-v2',[[.4,'多表选项'],[2.33,'保存框','open'],[3.73,'多表结果','done']])
embedded('ex-v3',[[.47,'备份弹窗','open'],[2.87,'选择路径'],[3.8,'确认'],[5.07,'返回','hide']])

const end=scenes.outro.start
click(end+.72,'关闭应用');sweep(end+.8,.45,'窗口收起')
synth('select',end+1.67,'品牌图标',-11)
sweep(end+2.7,.8,'片尾两栏展开')
for(let i=0;i<3;i++)click(end+6.18+i*.75,'片尾按钮 '+(i+1))
const duration_sec=end+scenes.outro.duration
fs.writeFileSync('tmp/film-actions.json',JSON.stringify({duration_sec,seed:42,actions:actions.sort((a,b)=>a.at_sec-b.at_sec)},null,2))
fs.writeFileSync('tmp/film-samples.json',JSON.stringify({duration_sec,starts:Object.fromEntries(Object.entries(scenes).map(([id,v])=>[id,v.start])),clips,samples:samples.sort((a,b)=>a.time-b.time)},null,2))
console.log(duration_sec,actions.length,samples.length)

