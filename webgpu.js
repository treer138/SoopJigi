// All frames stay on this device. The shared render graph in enhance.js uses
// top-left texture coordinates. WebGPU render targets use the same orientation.
async function cqWebGPU(canvas,fail){
  const adapter=await navigator.gpu.requestAdapter();
  if(!adapter || adapter.info?.isFallbackAdapter)throw Error('WebGPU 그래픽 장치 없음');
  const canTime=adapter.features.has('timestamp-query');
  const device=await adapter.requestDevice({requiredFeatures:canTime?['timestamp-query']:[]});
  let context,disposed=false,problem;
  function lost(err){
    if(disposed || problem)return;
    problem=err;
    fail(err);
  }
  function dispose(){
    if(disposed)return;
    disposed=true;
    context?.unconfigure();
    device.destroy();
  }
  device.lost.then(()=>lost(Error('WebGPU 연결 끊김')));
  device.addEventListener('uncapturederror',event=>lost(Error(event.error.message)));
  try{
    context=canvas.getContext('webgpu');
    // Present in the compositor's native channel order to avoid a full-frame conversion.
    const format=navigator.gpu.getPreferredCanvasFormat();
    const {TEXTURE_BINDING,RENDER_ATTACHMENT,COPY_DST}=GPUTextureUsage;
    context.configure({device,format,usage:RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC,alphaMode:'opaque'});
    const vertex=device.createShaderModule({code:`
      struct Vertex { @builtin(position) pos:vec4f, @location(0) uv:vec2f }
      @vertex fn main(@builtin(vertex_index) i:u32)->Vertex {
        let p=vec2f(f32((i<<1u)&2u),f32(i&2u));
        return Vertex(vec4f(p.x*2.-1.,1.-p.y*2.,0.,1.),p);
      }`});
    const sampler=device.createSampler({magFilter:'linear',minFilter:'linear'});
    const ready=[];
    function build(label,names){
      const {params,code}=cqKernels[label];
      const visibility=GPUShaderStage.FRAGMENT;
      const layout=device.createBindGroupLayout({entries:[
        {binding:0,visibility,sampler:{}},{binding:1,visibility,buffer:{}},
        ...names.map((_,i)=>({binding:i+2,visibility,texture:{}})),
        ...(label==='fineScene'?[{binding:8,visibility,storageTexture:{access:'write-only',format:'rgba8unorm'}}]:[])
      ]});
      const uniforms=device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
      const p={label,params,uniforms,layout,values:new Float32Array(4),groups:[]};
      const module=device.createShaderModule({label,code});
      ready.push(device.createRenderPipelineAsync({label,
        layout:device.createPipelineLayout({bindGroupLayouts:[layout]}),
        vertex:{module:vertex,entryPoint:'main'},
        fragment:{module,entryPoint:'main',targets:[{format}]}
      }).then(pipe=>{p.pipe=pipe},async err=>{
        const info=await module.getCompilationInfo();
        throw Error(label+' '+(info.messages.find(m=>m.type==='error')?.message||err.message));
      }));
      return p;
    }
    function surface(w,h,renderable=true,storage=false){
      if(!renderable){w=1920;h=1080}
      const tex=device.createTexture({size:[w,h],format:storage?'rgba8unorm':format,
        usage:storage?TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING:TEXTURE_BINDING|RENDER_ATTACHMENT|COPY_DST});
      return {tex,w,h,view:tex.createView()};
    }
    let program,pass,encoder,submitted=0,completed=0;
    // Sample once per 17 submissions to monitor rendering cost. Never read video data or synchronously wait on the GPU.
    let query,resolve,readback,pending=false,measure=false,ended=false,mean=0;
    if(canTime){
      query=device.createQuerySet({type:'timestamp',count:2});
      resolve=device.createBuffer({size:16,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC});
      readback=device.createBuffer({size:16,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
    }
    function bind(p,target,...inputs){
      const first=!encoder;
      if(first){measure=!!query && !pending && submitted%17===1;ended=false}
      let timestampWrites;
      if(measure && (first || !target)){
        timestampWrites={querySet:query};
        if(first)timestampWrites.beginningOfPassWriteIndex=0;
        if(!target){timestampWrites.endOfPassWriteIndex=1;ended=true}
      }
      encoder??=device.createCommandEncoder();
      const view=target?target.view:context.getCurrentTexture().createView();
      pass=encoder.beginRenderPass({label:p.label,timestampWrites,colorAttachments:[
        {view,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]}
      ]});
      program=p;
      pass.setPipeline(p.pipe);
      // Two ping-pong histories and initialization use a small fixed set of inputs.
      let cached=p.groups.find(g=>inputs.every((s,i)=>s===g.inputs[i]));
      if(!cached){
        const group=device.createBindGroup({layout:p.layout,entries:[
        {binding:0,resource:sampler},{binding:1,resource:{buffer:p.uniforms}},
        ...inputs.map((src,i)=>({binding:i+2,resource:src.view}))
        ]});
        cached={inputs,group};
        if(p.groups.length>=4)p.groups.shift();
        p.groups.push(cached);
      }
      pass.setBindGroup(0,cached.group);
    }
    function run(){
      // A pass with parameters appears at most once in a submission.
      if(program.dirty){
        device.queue.writeBuffer(program.uniforms,0,program.values);
        program.dirty=false;
      }
      pass.draw(3);
      pass.end();
    }
    function submit(){
      if(!encoder)return;
      if(ended){
        encoder.resolveQuerySet(query,0,2,resolve,0);
        encoder.copyBufferToBuffer(resolve,0,readback,0,16);
      }
      device.queue.submit([encoder.finish()]);
      if(ended){
        pending=true;
        readback.mapAsync(GPUMapMode.READ).then(()=>{
          if(disposed)return;
          const pair=new BigUint64Array(readback.getMappedRange());
          const ms=Number(pair[1]-pair[0])/1e6;
          readback.unmap();
          if(ms>0 && ms<200)mean=mean?mean*.85+ms*.15:ms;
        }).catch(()=>{query=null}).finally(()=>{pending=false});
      }
      encoder=null;
      const id=++submitted;
      device.queue.onSubmittedWorkDone().then(()=>{completed=id},lost);
    }
    const scalar=(index,value)=>{
      const next=Math.fround(value);
      if(program.values[index]!==next){program.values[index]=next;program.dirty=true}
    };
    return {name:'WebGPU',build,surface,bind,run,submit,dispose,
      timing:()=>mean?+mean.toFixed(2):null,ready:()=>Promise.all(ready),lag:()=>Math.max(0,submitted-completed-1),
      location:(p,key)=>p.params.indexOf(key),flag:scalar,scalar,
      release(target){target.tex.destroy()},
      upload(target,v){
        device.queue.copyExternalImageToTexture({source:v},{texture:target.tex},[1920,1080]);
      },
      check(){if(problem)throw problem}
    };
  }catch(e){dispose();throw e}
}
