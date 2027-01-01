(()=>{
  'use strict';
  const version='10.0.4';
  const config={...cqSettings.video,sharpness:45};
  const selector='video#livePlayer';
  // Leave playback and any separate player overlays untouched.
  const excludedContainers='#adLayer,#adPlayer';
  let session,failed,route=location.pathname,status='영상 보정 꺼짐';

  const header=`#version 300 es
      precision highp float;
      precision highp sampler2D;
      in vec2 uv;
      out vec4 result;
      const vec2 px=1./vec2(1920.,1080.);
      const vec3 luma=vec3(.25,.6,.15);
      float diff(vec3 a,vec3 b){return dot(abs(a-b),luma);}
      vec2 unpackV(vec2 code){return (code*255.-128.)*.25;}
      vec2 packV(vec2 v){return (round(v*4.)+128.)/255.;}
    `;

  function webGL(canvas){
    const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false});
    if(!gl)throw Error('WebGL 2 미지원');
    gl.disable(gl.DITHER);
    const T=gl.TEXTURE_2D;
    const vertex=`#version 300 es
      out vec2 uv;
      void main(){
        vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
        gl_Position=vec4(p*2.-1.,0.,1.);
        uv=p;
      }`;
    // Texture row zero represents the top of the video throughout the pipeline.
    // Only the final pass converts texture coordinates to screen coordinates.
    function build(label,names,body){
      const program=gl.createProgram();
      function attach(type,source){
        const shader=gl.createShader(type);
        gl.shaderSource(shader,source);
        gl.compileShader(shader);
        gl.attachShader(program,shader);
        gl.deleteShader(shader);
      }
      attach(gl.VERTEX_SHADER,vertex);
      attach(gl.FRAGMENT_SHADER,header+'uniform sampler2D '+names.join(',')+';\n'+body);
      gl.linkProgram(program);
      if(!gl.getProgramParameter(program,gl.LINK_STATUS)){
        console.warn('숲지기',gl.getProgramInfoLog(program),
          gl.getAttachedShaders(program).map(s=>gl.getShaderInfoLog(s)));
        throw Error('GPU 초기화 실패');
      }
      gl.useProgram(program);
      names.forEach((name,i)=>gl.uniform1i(gl.getUniformLocation(program,name),i));
      return program;
    }
    function surface(w,h,renderable=true){
      const tex=gl.createTexture();
      gl.bindTexture(T,tex);
      gl.texParameteri(T,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
      gl.texParameteri(T,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
      gl.texParameteri(T,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
      gl.texParameteri(T,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      if(!renderable)return {tex};
      gl.texImage2D(T,0,gl.RGBA,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
      const fb=gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,T,tex,0);
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)
        throw Error('GPU 버퍼 생성 실패');
      return {tex,fb,w,h};
    }
    function bind(program,target,...inputs){
      gl.useProgram(program);
      gl.bindFramebuffer(gl.FRAMEBUFFER,target?.fb??null);
      gl.viewport(0,0,target?.w??canvas.width,target?.h??canvas.height);
      for(let i=0;i<inputs.length;i++){
        gl.activeTexture(gl.TEXTURE0+i);
        gl.bindTexture(T,inputs[i].tex);
      }
    }
    const run=()=>gl.drawArrays(gl.TRIANGLES,0,3);
    let fence=null,lag=0;
    function submit(){
      if(fence){
        if(gl.clientWaitSync(fence,0,0)===gl.TIMEOUT_EXPIRED){lag++;return}
        gl.deleteSync(fence);
      }
      lag=0;
      fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
    }
    return {build,surface,bind,run,submit,lag:()=>lag,name:'WebGL 2',
      location:(program,name)=>gl.getUniformLocation(program,name),
      flag:(key,value)=>gl.uniform1i(key,!!value),scalar:(key,value)=>gl.uniform1f(key,value),
      release(target){gl.deleteFramebuffer(target.fb);gl.deleteTexture(target.tex)},
      upload(target,v){
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(T,target.tex);
        gl.texImage2D(T,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,v);
      },
      check(){if(gl.isContextLost())throw Error('GPU 처리 실패')},
      dispose(){gl.getExtension('WEBGL_lose_context')?.loseContext()}
    };
  }

  function renderer(canvas,backend=webGL(canvas)){
    const {build,surface,bind,run,location,flag,scalar}=backend;
    const copy=build('copy',['src'],`
      void main(){result=vec4(texture(src,vec2(uv.x,1.-uv.y)).rgb,1.);}
    `);

    // WebGL 2 adaptation of AMD FidelityFX FSR 1, ffx_fsr1.h (MIT).
    // Copyright (c) 2021 Advanced Micro Devices, Inc. See LICENSE-FSR.txt.
    // Intermediate frames never feed back into the source history.
    const easu=config.upscale && build('easu',['src','prev','flow'],`
      uniform bool finalPass;
      uniform bool useHistory;
      float light(vec3 rgb){return dot(rgb,vec3(.5,1.,.5));}
      vec3 texel(ivec2 p){
        return texelFetch(src,clamp(p,ivec2(0),textureSize(src,0)-1),0).rgb;
      }
      // Combine the four cross-shaped luma gradients around this output sample.
      vec3 edge(float top,float left,float centre,float right,float bottom){
        vec2 a=vec2(left,top),b=vec2(right,bottom);
        vec2 delta=b-a;
        vec2 slope=max(abs(b-centre),abs(centre-a));
        vec2 agreement=min(vec2(1.),abs(delta)/max(slope,vec2(.00001)));
        return vec3(delta,dot(agreement,agreement));
      }
      vec4 tap(vec3 color,vec2 offset,mat2 kernel,float lobe){
        vec2 d=kernel*offset;
        float r2=min(dot(d,d),1./lobe);
        float w=1.-lobe*r2, b=1.-.4*r2;
        return vec4(color,1.)*((1.5625*b*b-.5625)*w*w);
      }
      void main(){
        vec2 coord=finalPass?vec2(uv.x,1.-uv.y):uv;
        vec2 pos=coord*vec2(textureSize(src,0))-.5;
        ivec2 origin=ivec2(floor(pos));
        vec2 q=fract(pos);
        vec3 f=texel(origin),g=texel(origin+ivec2(1,0));
        vec3 j=texel(origin+ivec2(0,1)),k=texel(origin+ivec2(1,1));
        vec3 lo=min(min(f,g),min(j,k)),hi=max(max(f,g),max(j,k));
        // Avoid amplifying codec noise in nearly uniform areas.
        if(max(max(hi.r-lo.r,hi.g-lo.g),hi.b-lo.b)<.012){
          result=vec4(mix(mix(f,g,q.x),mix(j,k,q.x),q.y),1.);return;
        }
        vec3 b=texel(origin+ivec2(0,-1)),c=texel(origin+ivec2(1,-1));
        vec3 e=texel(origin+ivec2(-1,0)),h=texel(origin+ivec2(2,0));
        vec3 i=texel(origin+ivec2(-1,1)),l=texel(origin+ivec2(2,1));
        vec3 n=texel(origin+ivec2(0,2)),o=texel(origin+ivec2(1,2));
        float F=light(f),G=light(g),J=light(j),K=light(k);
        vec3 field=mix(
          mix(edge(light(b),light(e),F,G,J),edge(light(c),F,G,light(h),K),q.x),
          mix(edge(F,light(i),J,K,light(n)),edge(G,J,K,light(l),light(o)),q.x),q.y);
        vec2 axis=dot(field.xy,field.xy)<1./32768.?vec2(1.,0.):normalize(field.xy);
        float coherence=.25*field.z*field.z;
        float stretch=mix(1.,1./max(abs(axis.x),abs(axis.y)),coherence);
        float narrow=1.-.42*coherence;
        mat2 kernel=mat2(axis.x*stretch,-axis.y*narrow,axis.y*stretch,axis.x*narrow);
        float lobe=mix(.5,.21,coherence);
        vec4 sum=tap(b,vec2( 0,-1)-q,kernel,lobe)+tap(c,vec2(1,-1)-q,kernel,lobe)
                +tap(e,vec2(-1, 0)-q,kernel,lobe)+tap(f,vec2(0, 0)-q,kernel,lobe)
                +tap(g,vec2( 1, 0)-q,kernel,lobe)+tap(h,vec2(2, 0)-q,kernel,lobe)
                +tap(i,vec2(-1, 1)-q,kernel,lobe)+tap(j,vec2(0, 1)-q,kernel,lobe)
                +tap(k,vec2( 1, 1)-q,kernel,lobe)+tap(l,vec2(2, 1)-q,kernel,lobe)
                +tap(n,vec2( 0, 2)-q,kernel,lobe)+tap(o,vec2(1, 2)-q,kernel,lobe);
        vec3 value=clamp(sum.rgb/max(sum.a,.0001),lo,hi);
        // Reuse a sample from the previous grid only when the camera moved
        // by a fractional pixel and the two observations agree.
        if(useHistory){
          vec3 motion=texture(flow,coord).rgb;
          vec2 v=unpackV(motion.rg);
          vec2 offset=abs(v-round(v));
          float coverage=smoothstep(.08,.46,max(offset.x,offset.y));
          vec3 prior=texture(prev,coord-v*px).rgb;
          float agree=1.-smoothstep(.025,.105,diff(prior,value));
          float valid=coverage*motion.b*agree*smoothstep(.015,.07,diff(prior,texture(prev,coord).rgb));
          value=mix(value,clamp(prior,lo,hi),.22*valid);
        }
        result=vec4(value,1.);
      }`);
    const rcas=config.upscale && build('rcas',['src'],`
      uniform float strength;
      void main(){
        vec2 p=vec2(uv.x,1.-uv.y);
        vec2 unit=1./vec2(textureSize(src,0));
        vec3 c=texture(src,p).rgb;
        vec3 a=texture(src,p-vec2(unit.x,0.)).rgb;
        vec3 b=texture(src,p+vec2(unit.x,0.)).rgb;
        vec3 d=texture(src,p-vec2(0.,unit.y)).rgb;
        vec3 e=texture(src,p+vec2(0.,unit.y)).rgb;
        vec3 mn=min(min(a,b),min(d,e)),mx=max(max(a,b),max(d,e));
        vec3 headroom=min(min(c,mn)/max(mx,vec3(.0001)),
                          (1.-max(c,mx))/max(1.-mn,vec3(.0001)));
        float limit=min(.1875,.25*min(min(headroom.r,headroom.g),headroom.b));
        vec3 ring=a+b+d+e;
        vec4 y=vec4(dot(a,luma),dot(b,luma),dot(d,luma),dot(e,luma));
        float mid=dot(c,luma);
        float span=max(mid,max(max(y.x,y.y),max(y.z,y.w)))
                  -min(mid,min(min(y.x,y.y),min(y.z,y.w)));
        float noise=abs(dot(.25*ring-c,luma))/max(span,.0001);
        float detail=smoothstep(.015,.085,span);
        float ink=smoothstep(.45,.88,span);
        float gain=strength*(1.-.64*min(noise,1.))*detail*(1.-.40*ink);
        // Suppress overshoot just outside a step without weakening its centre.
        float beyond=max(0.,max(min(min(y.x,y.y),min(y.z,y.w))-mid,
                                mid-max(max(y.x,y.y),max(y.z,y.w))));
        float ringing=smoothstep(.08,.22,span)*(1.-smoothstep(.018,.06,beyond));
        // Increase definition inside upscaled sloping edges, without lifting flat noise.
        float enlarged=smoothstep(1080.,1650.,float(textureSize(src,0).y));
        gain*=1.+.42*enlarged*smoothstep(.09,.23,span)*(1.-ink);
        float w=-limit*gain;

        vec3 sharper=(c+ring*w)/(1.+4.*w);
        vec3 safe=clamp(sharper,min(c,mn),max(c,mx));
        sharper=mix(sharper,safe,ringing);
        // Bound ringing on subtitle outlines and thin high-contrast edges.
        result=vec4(c+clamp(sharper-c,vec3(-.055),vec3(.055)),1.);
      }`);
    const finalPass=easu && location(easu,'finalPass');
    const useHistory=easu && location(easu,'useHistory');
    const strength=rcas && location(rcas,'strength');
    const fusedScale=backend.name==='WebGPU' && config.interpolate && config.upscale &&
      build('scaleSharp',['src']);
    const fusedAmount=fusedScale && location(fusedScale,'amount');
    let scaled;
    const interpolate=config.interpolate && build('interpolate',['oldFrame','newFrame','field','scene'],`
      uniform float phase;
      void main(){
        vec3 c=texture(newFrame,uv).rgb;
        if(texelFetch(scene,ivec2(0),0).r>.5){result=vec4(c,1.);return;}
        vec3 m=textureLod(field,uv,0.).rgb;
        vec2 d=unpackV(m.rg)*px;
        vec3 a=textureLod(oldFrame,uv-d*phase,0.).rgb,b=textureLod(newFrame,uv+d*(1.-phase),0.).rgb;
        float err=diff(a,b),change=diff(c,textureLod(oldFrame,uv,0.).rgb);
        float trust=smoothstep(.3,.75,m.b)*(1.-smoothstep(.045,.16,err));
        float w=trust*smoothstep(.004,.04,change+max(0.,diff(b,c)-err));
        vec3 nearest=phase<.5?textureLod(oldFrame,uv,0.).rgb:c;
        result=vec4(mix(nearest,mix(a,b,phase),w),1.);
      }`);
    const phaseKey=interpolate && location(interpolate,'phase');
    let middle,sharpPair,sharpValid=false,sharpActive=false;
    function present(src,enlarge,amount){
      if(!enlarge && scaled){
        backend.release(scaled);
        scaled=null;
      }
      if(enlarge){
        if(amount && (!scaled || scaled.w!==canvas.width || scaled.h!==canvas.height)){
          if(scaled)backend.release(scaled);
          scaled=surface(canvas.width,canvas.height);
        }
        bind(easu,amount?scaled:null,src,display[1],field||frames[0]);
        flag(useHistory,src!==middle && flowReady && tier===0);
        flag(finalPass,!amount);run();
        src=scaled;
      }
      if(amount){
        bind(rcas,null,src);
        scalar(strength,amount*.01);run();
      }else if(!enlarge){
        bind(copy,null,src);run();
      }
    }
    const frames=[surface(0,0,false),surface(0,0,false)];
    const restore=config.upscale && build('restore',['src','prev','flow','scene'],`
      uniform bool continuous;
      // Only average similar colours. Weights fade at visible text and object edges.
      vec4 nearSample(vec3 c,vec3 n,float threshold){
        float w=1.-smoothstep(threshold*.32,threshold,diff(n,c));
        return vec4((n-c)*w,w);
      }
      void main(){
        vec3 c=texture(src,uv).rgb;
        if(min(c.r,min(c.g,c.b))>.98 || max(c.r,max(c.g,c.b))<.02){
          result=vec4(c,0.);return;
        }
        vec2 x=vec2(px.x,0.),y=vec2(0.,px.y);
        vec3 l=texture(src,uv-x).rgb,r=texture(src,uv+x).rgb;
        vec3 u=texture(src,uv-y).rgb,d=texture(src,uv+y).rgb;
        vec3 lo=min(c,min(min(l,r),min(u,d)));
        vec3 hi=max(c,max(max(l,r),max(u,d)));
        float span=dot(hi-lo,luma);
        vec4 sceneInfo=continuous?texelFetch(scene,ivec2(0),0):vec4(1.,0.,0.,0.);
        bool trusted=continuous && sceneInfo.r<.5;
        float darkness=1.-smoothstep(.09,.36,dot(c,luma));
        float shadow=trusted?mix(darkness,sceneInfo.g,.24):darkness;
        float textureLevel=trusted?sceneInfo.b:.5;
        float change=trusted?sceneInfo.a:0.;
        float smoothArea=1.-smoothstep(.022,.070,span);
        vec4 ring=nearSample(c,l,.05)+nearSample(c,r,.05)+nearSample(c,u,.05)+nearSample(c,d,.05);
        vec3 correction=ring.rgb/max(1.,ring.a)*((.40+.07*shadow)*smoothArea);
        if(smoothArea>.1){
          vec3 a=textureLod(src,uv-3.5*x,0.).rgb,b=textureLod(src,uv+3.5*x,0.).rgb;
          vec3 f=textureLod(src,uv-3.5*y,0.).rgb,g=textureLod(src,uv+3.5*y,0.).rgb;
          // Spread shallow quantisation steps along the gradient, never across a large edge.
          float reach=max(max(diff(c,a),diff(c,b)),max(diff(c,f),diff(c,g)));
          float evidence=max(smoothstep(.002,.012,span),smoothstep(.014,.023,reach));
          float gentle=(1.-smoothstep(.034,.065,reach))*evidence;
          float threshold=mix(.026,.038+.005*shadow,gentle);
          vec4 wide=nearSample(c,a,threshold)+nearSample(c,b,threshold)
                   +nearSample(c,f,threshold)+nearSample(c,g,threshold);
          correction+=wide.rgb/max(1.,wide.a)*((.21+.12*gentle)*smoothArea);
          vec2 slope=vec2(dot(b-a,luma),dot(g-f,luma));
          vec3 gradient=abs(slope.x)>abs(slope.y)?(a+b)*.5:(f+g)*.5;
          correction+=(gradient-c)*(.33+.12*shadow)*evidence*(1.-smoothstep(.028,.049,reach))*smoothArea;
          // A weak step at an 8/16-pixel boundary with flat samples on either side.
          vec2 tile=mod(floor(gl_FragCoord.xy),8.);
          vec3 sx=tile.x<1.?l-c:(tile.x>6.?r-c:vec3(0.));
          vec3 sy=tile.y<1.?u-c:(tile.y>6.?d-c:vec3(0.));
          float flatX=1.-smoothstep(.005,.029,diff(a,l)+diff(b,r));
          float flatY=1.-smoothstep(.005,.029,diff(f,u)+diff(g,d));
          correction+=smoothArea*((.14+.02*gentle)*(sx+sy)+.16*gentle*(flatX*sx+flatY*sy));
        }
        // Follow the sharp luminance boundary to the matching side of a blurred
        // chroma edge. Remove the luminance component of the correction.
        if(span>.07){
          vec3 nearX=diff(c,l)<diff(c,r)?l:r;
          vec3 nearY=diff(c,u)<diff(c,d)?u:d;
          vec3 same=diff(l,r)>diff(u,d)?nearX:nearY;
          vec3 farSide=diff(l,r)>diff(u,d)?l+r-same:u+d-same;
          float dy=abs(dot(c-same,luma));
          float border=smoothstep(.055,.19,abs(dot(c-farSide,luma)));
          vec3 chroma=same-c-vec3(dot(same-c,luma));
          vec3 other=c-farSide-vec3(dot(c-farSide,luma));
          float sameHue=smoothstep(.0002,.004,dot(chroma,other));
          float follow=smoothstep(.001,.005,dot(other,other))*border*(1.-smoothstep(.008,.045,dy))*sameHue;
          float peak=max(abs(chroma.r),max(abs(chroma.g),abs(chroma.b)));
          c+=chroma*min(.68,.052/max(.0001,peak))*follow;
        }
        // A small excursion beyond the local range beside a strong transition
        // is a ringing candidate. Never erase a high-contrast one-pixel stroke.
        vec3 acrossX=clamp(c,min(l,r),max(l,r))-c;
        vec3 acrossY=clamp(c,min(u,d),max(u,d))-c;
        vec3 over=diff(l,r)>diff(u,d)?acrossX:acrossY;
        float halo=smoothstep(.08,.18,span)*(1.-smoothstep(.008,.042,dot(abs(over),luma)));
        float lockAge=0.;
        vec3 clean=c+clamp(correction+.46*halo*over,vec3(-.016),vec3(.016));
        if(trusted){
          vec3 motion=texture(flow,uv).rgb;
          vec2 v=unpackV(motion.rg);
          vec4 fixedSample=texture(prev,uv);
          vec3 still=fixedSample.rgb;
          vec3 aligned=texture(prev,uv-v*px).rgb;
          float stationary=diff(c,still);
          float valid=smoothstep(.40,.85,motion.b)*smoothstep(.008,.035,stationary);
          vec3 prior=mix(still,aligned,valid);
          float confidence=1.-smoothstep(.012,.048,diff(prior,c));
          // Alpha stores the age of a stable edge. Expire on motion or a cut.
          float quiet=1.-smoothstep(.009,.035,stationary);
          float feature=smoothstep(.055,.22,span);
          lockAge=min(1.,fixedSample.a+.22)*quiet*feature;
          float stable=(mix(.09,.66+.05*shadow,smoothArea)+.39*lockAge)*confidence;
          stable*=1.-.28*change*(1.-quiet);
          // Restore only persistent mid-contrast details. Reject one-frame noise,
          // strong text outlines and unreliable motion. Bound the correction per frame.
          float band=smoothstep(.035,.08,span)*(1.-smoothstep(.13,.23,span));
          band*=1.-smoothstep(.07,.15,max(diff(l,r),diff(u,d)));
          float support=confidence*max(quiet,valid)*(1.-.55*change);
          float fine=dot(c-(l+r+u+d)*.25,luma);
          float micro=clamp(fine,-.022,.022)*band*support*(.30+.14*textureLevel);
          clean+=vec3(micro);
          vec3 bounded=clamp(prior,lo-.004,hi+.004);
          clean=mix(clean,bounded,stable);
        }
        result=vec4(clean,lockAge);
      }
    `);
    const continuousKey=restore && location(restore,'continuous');
    const filtered=restore && [surface(1920,1080),surface(1920,1080)];
    let display=frames,field,cutMask,tier=0,loaded=false,pending=false;
    // A temporal prior is only valid when the last pair was actually processed.
    let flowReady=false,hasPrior=false,smallValid=false;
    const alignHistory=createHistoryAligner();

    function createHistoryAligner(){
      // A filtered 4:1 pyramid level limits aliasing during large-motion search.
      const reduce=build('reduce',['src'],`
        void main(){
          result=.25*(texture(src,uv-px)+texture(src,uv+px)
                    +texture(src,uv+vec2(px.x,-px.y))+texture(src,uv+vec2(-px.x,px.y)));
        }`);
      // Estimate A->B and B->A independently. Units are full-resolution pixels.
      // The nine reference samples are reused across all candidate displacements.
      // Constant indices keep the patch in registers. Preserve row-major addition
      // order and the original sampling coordinates, including fractional offsets.
      // WebGL drivers can contract constant coordinate arithmetic differently.
      // Keep the original dynamic offsets there to preserve subpixel matches.
      function patch(fn){
        if(backend.name==='WebGL 2'){
          return `for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
            vec2 p=uv+vec2(i,j)*stepUV;
            ${fn('(j+1)*3+i+1','p')}
          }`;
        }
        return Array.from({length:9},(_,k)=>fn(k,`uv+vec2(${k%3-1},${Math.floor(k/3)-1})*stepUV`)).join('\n');
      }
      const search=`
        float base[9];
        vec2 stepUV;
        float cost(sampler2D target,vec2 d,float bound){
          float sum=0.;
          vec2 offset=d*px;
          // Each remaining term is nonnegative. Once the first row already
          // ties the current best, the last six reads cannot change the winner.
          float penalty=.00028*length(d);
          if(penalty>=bound)return bound;
          ${patch((k,point)=>`sum+=abs(dot(textureLod(target,${point}+offset,0.).rgb,luma)-base[${k}]);`+
            (k===2?'if(sum/9.+penalty>=bound)return bound;':''))}
          return sum/9.+penalty;
        }
        void testMove(sampler2D target,vec2 d,inout float low,inout vec2 best){
          float score=cost(target,d,low);
          if(score<low){best=d;low=score;}
        }
        float referenceA[9];float referenceB[9];
        float classifyPatch(sampler2D src,sampler2D target){
          float sum=0.;
          ${patch((k,point)=>`{
            float av=dot(textureLod(src,${point},0.).rgb,luma);
            float bv=dot(textureLod(target,${point},0.).rgb,luma);
            referenceA[${k}]=av;
            referenceB[${k}]=bv;
            sum+=abs(bv-av);
          }`)}
          return sum/9.;
        }
        void selectPatch(bool reverse){
          ${patch(k=>`base[${k}]=reverse?referenceB[${k}]:referenceA[${k}];`)}
        }
        vec2 searchMoving(sampler2D target,vec2 seed,vec2 consensusV,float support,float low){
          vec2 best=vec2(0.);
          #ifdef COARSE
            for(int j=-4;j<=4;j++)for(int i=-4;i<=4;i++){
              if(i!=0 || j!=0)testMove(target,vec2(i,j)*4.,low,best);
            }
            for(int i=-2;i<=2;i++){
              testMove(target,vec2(24.,float(i)*8.),low,best);
              testMove(target,vec2(-24.,float(i)*8.),low,best);
              testMove(target,vec2(float(i)*8.,24.),low,best);
              testMove(target,vec2(float(i)*8.,-24.),low,best);
            }
            float stride=4.;
          #else
            float agreed=all(equal(consensusV,vec2(0.)))?low:cost(target,consensusV,2.);
            if(agreed<.00028*length(consensusV)+.002 && support>.4)return consensusV;
            if(agreed<low){low=agreed;best=consensusV;}
            if(any(notEqual(seed,consensusV)) && any(notEqual(seed,vec2(0.))))testMove(target,seed,low,best);
            float stride=2.;
          #endif
          for(int pass=0;pass<2;pass++){
            if(low<.00028*length(best)+.001)break;
            #ifdef COARSE
              // The inner stride-4 neighbourhood was already tested in full.
              if(pass==0 && max(abs(best.x),abs(best.y))<=12.){stride*=.5;continue;}
            #endif
            vec2 centre=best;
            for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
              if(i!=0 || j!=0)testMove(target,centre+vec2(i,j)*stride,low,best);
            }
            stride*=.5;
          }
          #ifndef COARSE
            // Refine a valid integer match, but leave an exact match alone.
            for(int pass=0;pass<2;pass++){
              if(low<.00028*length(best)+.0015)break;
              vec2 centre=best;
              testMove(target,centre+vec2(stride,0.),low,best);
              testMove(target,centre-vec2(stride,0.),low,best);
              testMove(target,centre+vec2(0.,stride),low,best);
              testMove(target,centre-vec2(0.,stride),low,best);
              stride*=.5;
            }
          #endif
          return clamp(best,vec2(-31.),vec2(31.));
        }
      `;
      const coarse=build('coarse',['a','b'],'#define COARSE\n'+search+`
        void main(){
          stepUV=px*8.;
          float change=classifyPatch(a,b);
          if(change<.006){result=vec4(128./255.);return;}
          selectPatch(false);
          vec2 f=searchMoving(b,vec2(0.),vec2(0.),0.,change);
          selectPatch(true);
          vec2 r=searchMoving(a,vec2(0.),vec2(0.),0.,change);
          result=vec4(packV(f),packV(r));
        }`);
      // Prefer locally repeated motion over isolated matches in noisy or flat
      // patches. Test it again at full resolution before trusting it.
      const consensus=build('consensus',['grid'],`
        void main(){
          vec2 v[18];
          int index=0;
          for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
            vec4 pair=texelFetch(grid,clamp(ivec2(gl_FragCoord.xy)+ivec2(i,j),ivec2(0),textureSize(grid,0)-1),0);
            v[index++]=unpackV(pair.rg);
            v[index++]=-unpackV(pair.ba);
          }
          // Unanimous votes always produce the same displacement and saturate support.
          bool unanimous=true;
          for(int i=1;i<18;i++)unanimous=unanimous && all(equal(v[i],v[0]));
          if(unanimous){result=vec4(packV(v[0]),1.,1.);return;}
          float best=-1.;
          vec2 motion=vec2(0.);
          for(int i=0;i<18;i++){
            float support=(i==8||i==9)?.65:0.;
            vec2 ref=v[i];
            // A tied vector cannot replace an earlier winner. Centre votes
            // have a bonus and are the only exception.
            if(i!=8 && i!=9 && best>=0. && all(equal(ref,motion)))continue;
            ${Array.from({length:18},(_,k)=>`{
              vec2 delta=ref-v[${k}];
              support+=max(0.,1.-dot(delta,delta)/12.);
            }`).join('\n')}
            if(support>best){best=support;motion=v[i];}
          }
          result=vec4(packV(motion),min(1.,best/10.),1.);
        }`);
      // Detect a global discontinuity after compensating for camera movement.
      // Keep the decision on the GPU so the video thread never waits for readPixels.
      const fused=backend.name!=='WebGL 2';
      const stats=`
        vec4 sceneStats(){
          float bad=0.,sum=0.,dark=0.,textureEnergy=0.;
          for(int j=0;j<9;j++)for(int i=0;i<16;i++){
            vec2 p=(vec2(i,j)+.5)/vec2(16.,9.);
            vec3 region=textureLod(guide,p,0.).rgb;
            vec2 d=unpackV(region.rg);
            vec3 c=textureLod(lowA,p,0.).rgb;
            float e=min(diff(c,textureLod(lowB,p,0.).rgb),diff(c,textureLod(lowB,p+px*d,0.).rgb));
            dark+=1.-smoothstep(.10,.40,dot(c,luma));
            textureEnergy+=smoothstep(.018,.13,diff(c,textureLod(lowA,p+vec2(4.,4.)*px,0.).rgb));
            sum+=e;
            bad+=step(.10,e);
          }
          float cut=max(step(.22*144.,sum),step(.54*144.,bad));
          // Keep scene adaptation entirely on the GPU. A cut invalidates history.
          return vec4(cut,dark/144.,textureEnergy/144.,smoothstep(.012,.09,sum/144.));
        }`;
      const detect=!fused && build('detect',['lowA','lowB','guide'],stats+`
        void main(){result=sceneStats();}
      `);
      // One writer publishes the scene statistics. The next passes consume
      // them after the entire grid finishes, so no cross-fragment barrier is needed.
      const fine=build(fused?'fineScene':'fine',fused?
        ['a','b','coarseFlow','lowA','guide','lowB']:['a','b','coarseFlow','scene','guide'],
        search+(fused?stats+`
          layout(set=0,binding=8,rgba8) uniform writeonly image2D sceneOutput;
          void main(){
            if(all(lessThan(gl_FragCoord.xy,vec2(1.))))imageStore(sceneOutput,ivec2(0),sceneStats());
        `:`
          void main(){
            if(texelFetch(scene,ivec2(0),0).r>.5){result=vec4(128./255.);return;}
        `)+`
          stepUV=px*4.;
          float change=classifyPatch(a,b);
          vec3 voted=texelFetch(guide,ivec2(gl_FragCoord.xy)/2,0).rgb;
          vec2 consensusV=round(unpackV(voted.rg));
          // Static patches on an object boundary may inherit a neighbour's
          // displacement. Test only that displacement, in both directions.
          if(change<.006){
            vec2 f=vec2(0.),r=vec2(0.);
            if(voted.b>.48 && any(notEqual(consensusV,vec2(0.)))){
              selectPatch(false);
              if(cost(b,consensusV,2.)<.018)f=consensusV;
              selectPatch(true);
              if(cost(a,-consensusV,2.)<.018)r=-consensusV;
            }
            result=vec4(packV(f),packV(r));return;
          }
          vec4 guess=texelFetch(coarseFlow,ivec2(gl_FragCoord.xy)/2,0);
          selectPatch(false);
          vec2 f=searchMoving(b,round(unpackV(guess.rg)),consensusV,voted.b,change);
          selectPatch(true);
          vec2 r=searchMoving(a,round(unpackV(guess.ba)),-consensusV,voted.b,change);
          result=vec4(packV(f),packV(r));
        }`);
      // Round trips are measured in each endpoint's coordinates. Nearby reliable
      // vectors can repair a weak estimate, but cannot pull a fixed tile into motion.
      const resolve=build('resolve',['pairs','lastFlow','scene'],`
        uniform bool history;
        vec3 candidate(vec2 p){
          vec4 v=textureLod(pairs,p,0.);
          vec2 f=unpackV(v.rg),r=unpackV(v.ba);
          vec2 back=unpackV(textureLod(pairs,p+f*px,0.).ba);
          vec2 forth=unpackV(textureLod(pairs,p+r*px,0.).rg);
          float radius=1.5+.10*(length(f)+length(r));
          float cf=1.-smoothstep(.4,radius,length(f+back));
          float cr=1.-smoothstep(.4,radius,length(r+forth));
          float agree=1.-smoothstep(.5,radius*1.6,length(f+r));
          float trust=max(min(cf,cr),.85*agree)*(.25+.75*agree);
          // A newly exposed edge may have a single valid correspondence.
          if(agree<.3){
            float left=cf*step(.5,length(f)),right=cr*step(.5,length(r));
            if(abs(left-right)>.55)return vec3(left>right?f:-r,.74*max(left,right));
          }
          return vec3((f-r)*.5,trust);
        }
        void main(){
          vec3 v=candidate(uv);
          if(texelFetch(scene,ivec2(0),0).r>.5 || dot(v.xy,v.xy)<.04){
            result=vec4(packV(vec2(0.)),0.,0.);return;
          }
          vec2 cell=1./vec2(textureSize(pairs,0));
          vec2 sum=vec2(0.);
          float support=0.;
          for(int j=0;j<4;j++){
            vec2 offset=j<2?vec2(j==0?-1.:1.,0.):vec2(0.,j==2?-1.:1.);
            vec3 n=candidate(uv+offset*cell);
            float w=n.z*(1.-smoothstep(.5,3.,length(n.xy-v.xy)));
            sum+=w*n.xy;support+=w;
          }
          vec2 d=(v.xy+sum)/(1.+support);
          float trust=max(v.z,min(.9,support*.32));
          if(history){
            vec3 old=texture(lastFlow,uv-d*px).rgb;
            vec2 prior=unpackV(old.rg);
            float stable=old.b*(1.-smoothstep(.5,2.5,length(d-prior)));
            d=mix(d,prior,.28*stable);
          }
          result=vec4(packV(d),trust,1.);
        }`);
      const history=location(resolve,'history');
      const small=[surface(480,270),surface(480,270)];
      const rough=surface(80,45),guide=surface(80,45),scene=surface(1,1,true,fused),pairs=surface(160,90);
      const fields=[surface(160,90),surface(160,90)];
      return ()=>{
        small.reverse();
        if(!smallValid){bind(reduce,small[1],frames[1]);run()}
        bind(reduce,small[0],frames[0]);run();
        bind(coarse,rough,small[1],small[0]);run();
        bind(consensus,guide,rough);run();
        if(fused){
          bind(fine,pairs,frames[1],frames[0],rough,small[1],guide,small[0],scene);
        }else{
          bind(detect,scene,small[1],small[0],guide);run();
          bind(fine,pairs,frames[1],frames[0],rough,scene,guide);
        }
        run();
        fields.reverse();
        bind(resolve,fields[0],pairs,fields[1],scene);
        flag(history,hasPrior);run();
        field=fields[0];cutMask=scene;
        flowReady=true;
      };
    }
    return {
      name:backend.name,timing:backend.timing,lag:backend.lag,dispose:backend.dispose,
      upload(v,continuous=true,quality=0,sync=false){
        if(pending)backend.submit();
        continuous=continuous && loaded && tier===quality;
        tier=quality;
        loaded=true;
        hasPrior=continuous && flowReady;
        smallValid=hasPrior;
        flowReady=false;
        frames.reverse();
        backend.upload(frames[0],v);
        pending=true;
        display=frames;
        if(restore && tier<2){
          if(continuous && tier===0)alignHistory();
          filtered.reverse();
          bind(restore,filtered[0],frames[0],filtered[1],field||frames[0],cutMask||frames[0]);
          flag(continuousKey,flowReady);run();
          display=filtered;
        }
        // Cache display-sized inputs. Scale and sharpen at source cadence,
        // leaving only motion compensation for the extra display ticks.
        sharpActive=false;
        if(sharpPair && (sharpPair[0].w!==canvas.width || sharpPair[0].h!==canvas.height)){
          sharpPair.forEach(x=>backend.release(x));
          sharpPair=null;sharpValid=false;
        }
        if(sync && flowReady && backend.name==='WebGPU' && config.sharpness){
          sharpPair??=[surface(canvas.width,canvas.height),surface(canvas.width,canvas.height)];
          sharpPair.reverse();
          for(let i=sharpValid?0:1;i>=0;i--){
            let input=display[i];
            if(canvas.height>1080){
              bind(fusedScale,sharpPair[i],input);
              scalar(fusedAmount,config.sharpness*.01);run();
              continue;
            }
            bind(rcas,sharpPair[i],input);
            scalar(strength,config.sharpness*.01);run();
          }
          sharpActive=true;
        }
        sharpValid=sharpActive;
      },
      draw(phase=1){
        if(sharpActive){
          if(phase<1){
            bind(interpolate,null,sharpPair[1],sharpPair[0],field,cutMask);
            scalar(phaseKey,phase);run();
          }else{bind(copy,null,sharpPair[0]);run()}
          backend.submit();pending=false;backend.check();return;
        }
        let src=display[0];
        if(phase<1 && interpolate && flowReady){
          middle??=surface(1920,1080);
          bind(interpolate,middle,display[1],display[0],field,cutMask);
          scalar(phaseKey,phase);run();
          src=middle;
        }
        present(src,canvas.height>1080,config.sharpness);
        backend.submit();pending=false;backend.check();
      }
    };
  }

  function stop(reason){
    const old=session;
    session=null;
    old?.dispose();
    status=reason;
  }
  // Disabling/reloading the extension invalidates its isolated context, but
  // callbacks already registered with the page can keep running indefinitely.
  let retired=false,checkTimer,observed,outside=false;
  const viewport=typeof IntersectionObserver==='function' && new IntersectionObserver(entries=>{
    if(!active())return;
    for(const entry of entries)if(entry.target===observed)outside=!entry.isIntersecting;
    check();
  });
  function observe(v){
    if(!viewport || v===observed)return;
    viewport.disconnect();
    observed=v;
    outside=false;
    if(v)viewport.observe(v);
  }
  const owner=chrome.runtime.id;
  function active(){
    if(retired)return false;
    try{
      if(owner && chrome.runtime?.id===owner)return true;
    }catch{} // Chromium may throw when reading an invalidated context.
    retired=true;
    clearInterval(checkTimer);
    observe(null);
    document.removeEventListener('visibilitychange',check);
    document.removeEventListener('fullscreenchange',check);
    stop('확장 프로그램 종료');
    return false;
  }
  let preferGL=false;
  async function start(v){
    const webgpu=!preferGL && typeof cqWebGPU==='function' && !!navigator.gpu;
    let backend,gpu,initTimer,pressure=0,level=0,severe=0;
    const canvas=document.createElement('canvas');
    canvas.setAttribute('aria-hidden','true');
    canvas.dataset.ffRenderer='soop10';
    canvas.style.cssText='position:absolute;pointer-events:none;display:none;max-width:none';
    // Chromium can count a fully occluded MediaStream as dropped even
    // while its decoded frames arrive on time. Keep that layer composited.
    function syncSource(){
      canvas.style.opacity=v.srcObject instanceof MediaStream?'0.999':'';
    }
    syncSource();
    v.addEventListener('loadedmetadata',syncSource);
    let frame,raf,lastTime,lastCount,period=0,stamp=0;
    let baseline=v.getVideoPlaybackQuality(),slow=0,history=false;
    let cooldown=0,healthy=0,retryDelay=5000;
    let limited=false,lowTicks=0,recoveryStart=0,recoveryTicks=0;
    let since=performance.now(),inputs=0,outputs=0,ticks=0;
    let interval=0,stable=0,generated=0,backoff=0,missed=0;
    let pair=false,anchor=0,fresh=false,congested=0;
    let expected=0,ageSum=0,ageSamples=0,ageMax=0,leadSum=0,leadSamples=0;
    session={v,canvas,dispose(){
      v.removeEventListener('loadedmetadata',syncSource);
      if(frame!==undefined)v.cancelVideoFrameCallback(frame);
      cancelAnimationFrame(raf);
      canvas.remove();
      if(initTimer)clearTimeout(initTimer);
      if(backend)backend.dispose();
      else gpu?.dispose?.();
    }};
    function fail(err){
      if(session?.canvas!==canvas || !active())return;
      if(webgpu && err.name!=='SecurityError'){
        preferGL=true;
        console.warn('숲지기 WebGPU → WebGL 2',err.message);
        stop('WebGL 2로 전환 중');
        check();
        return;
      }
      failed={v,message:(err.name==='SecurityError'?'영상 픽셀 접근 제한':err.message)+' · 원본 재생'};
      stop(failed.message);
    }
    try{
      v.after(canvas);
      if(webgpu){
        status='WebGPU 준비 중';
        initTimer=setTimeout(()=>fail(Error('WebGPU 준비 시간 초과')),5000);
        backend=await cqWebGPU(canvas,fail);
        if(session?.canvas!==canvas){backend.dispose();return}
        if(!active())return;
        gpu=renderer(canvas,backend);
        await backend.ready();
        if(session?.canvas!==canvas || !active())return;
        clearTimeout(initTimer);
        backend.check();
        since=performance.now();
        baseline=v.getVideoPlaybackQuality();
      }else gpu=renderer(canvas);
      canvas.addEventListener('webglcontextlost',()=>fail(Error('GPU 연결 끊김')));
      status='영상 처리 준비 중';
      function setQuality(next){
        level=next;
        slow=severe=healthy=0;
        history=false;
      }
      // macOS can leave the tab "visible" while its window is on another
      // desktop. Look for the measured 100 ms cadence, never for blur alone.
      function changeCadence(now,pause,interval){
        pair=fresh=false;anchor=stable=generated=missed=0;
        ageSum=ageSamples=ageMax=leadSum=leadSamples=0;
        limited=pause;
        lowTicks=recoveryStart=recoveryTicks=0;
        lastTime=lastCount=undefined;
        history=false;
        period=0;
        slow=healthy=severe=inputs=outputs=pressure=0;
        ticks=1;
        since=now;
        baseline=v.getVideoPlaybackQuality();
        // Preserve a real GPU backoff that started before the scheduler limit.
        if(cooldown && cooldown<=now)cooldown=0;
        canvas.style.display='none';
        const hz=Math.round(1000/interval);
        status=pause?'브라우저 갱신 제한 · 약 '+hz+' Hz · 원본 재생':'화면 갱신 복귀 · 측정 중';
        canvas.dataset.cqStats=JSON.stringify({version,backend:gpu.name,level,limited,cooldown:!!cooldown,hz,
          input:0,draw:0,dropped:0,total:0});
      }
      function tick(now){
        if(session?.canvas!==canvas || !active())return;
        const delta=now-stamp;
        stamp=now;
        raf=requestAnimationFrame(tick);
        if(limited){
          ticks++;
          if(delta>1 && delta<45){
            if(!recoveryTicks)recoveryStart=now-delta;
            recoveryTicks++;
            // An inspection can briefly resume callbacks for one second.
            // A focused page may recover faster, but focus is not required.
            if(recoveryTicks>=6 && (document.hasFocus() || now-recoveryStart>=1150)){
              changeCadence(now,false,(now-recoveryStart)/recoveryTicks);
            }
          }else recoveryTicks=0;
          return;
        }
        lowTicks=delta>=88 && delta<=112 ? lowTicks+1 : 0;
        if(lowTicks>=3){
          changeCadence(now,true,delta);
          return;
        }
        ticks++;
        if(delta>1 && delta<55){
          interval=stable ? .95*interval+.05*delta : delta;
          stable++;
        }else stable=0;
        if(pair){
          if(v.paused || v.seeking || document.hidden || cooldown || !v.isConnected){
            pair=false;anchor=0;return;
          }
          // Align the source clock to the display without rounding the refresh
          // ratio. Keep the fractional remainder across successive source pairs.
          if(fresh){
            const target=now-interval*.5;
            anchor=anchor && Math.abs(target-anchor)<period*.75 ?
              anchor+.08*(target-anchor) : target;
          }
          const phase=Math.max(0,Math.min(1,(now-anchor)/period));
          // Advance by less than a refresh, never extrapolate beyond the
          // newest decoded input. The last tick can just copy the cached image.
          const advanced=Math.min(1,phase+Math.min(.30,.76*interval/period));
          const depth=gpu.lag?.()??0;
          // A timestamp average can remain high across several refreshes.
          // Only throttle if submissions are actually backing up.
          const overloaded=depth>=2 || (depth>0 && gpu.timing?.()>interval);
          congested=overloaded ? congested+1 : 0;
          if(congested>=5){backoff=now+250;pressure++;congested=0}
          const t=(overloaded && !fresh) || !stable || now<backoff ? 1 : advanced;
          try{draw(t)}catch(e){fail(e);return}
          // Estimated content age at this display tick relative to source
          // presentation. Excludes the physical panel and network latency.
          if(expected && !overloaded && stable && now>=backoff){
            leadSum+=(t-phase)*period;leadSamples++;
            const age=Math.max(0,now-expected+(1-t)*period);
            ageSum+=age;ageSamples++;ageMax=Math.max(ageMax,age);
          }
          if(t<1)generated++;
          else pair=false;
          fresh=false;
        }
        if(delta>250)history=false;
      }
      raf=requestAnimationFrame(tick);
      function draw(phase=1){
        // Completion checks are asynchronous. Never block the decoder on a GPU fence.
        if(gpu.lag?.()>=3)pressure++;
        gpu.draw(phase);
        if(canvas.style.display!=='block')canvas.style.display='block';
        outputs++;
      }
      let lastW,lastH,lastLeft,lastTop;
      function update(now,m){
        if(session?.canvas!==canvas || !active())return;
        if(v.mediaKeys || route!==location.pathname || !v.isConnected || v.paused || v.seeking || v.videoWidth!==1920 || v.videoHeight!==1080 || document.hidden){
          stop('원본 재생');return;
        }
        if(limited){
          // No texture uploads or canvas work. Keep raw source losses available
          // for diagnostics, isolated from foreground performance windows.
          const elapsed=now-since;
          inputs++;
          if(elapsed>=1200){
            const quality=v.getVideoPlaybackQuality();
            canvas.dataset.cqStats=JSON.stringify({version,backend:gpu.name,level,limited,cooldown:!!cooldown,hz:Math.round(ticks*1000/elapsed),
              input:Math.round(inputs*1000/elapsed),draw:0,
              dropped:quality.droppedVideoFrames-baseline.droppedVideoFrames,
              total:quality.totalVideoFrames-baseline.totalVideoFrames});
            baseline=quality;since=now;inputs=ticks=0;
          }
          schedule();return;
        }
        const count=m.presentedFrames-lastCount;
        lastCount=m.presentedFrames;
        const duration=(m.mediaTime-lastTime)*1000/(v.playbackRate*count);
        lastTime=m.mediaTime;
        if(duration>5 && duration<80)period=period ? .85*period+.15*duration:duration;
        const continuous=history && count===1 && duration>period*.7 && duration<period*1.3;

        const w=v.clientWidth,h=v.clientHeight;
        const scale=!cooldown && !config.eco?Math.min([2,4/3,1][level],3840/v.videoWidth,devicePixelRatio*Math.min(w/v.videoWidth,h/1080)):1;
        const width=Math.round(v.videoWidth*Math.max(1,scale));
        const height=Math.round(1080*Math.max(1,scale));
        if(canvas.width!==width || canvas.height!==height){
          canvas.width=width;canvas.height=height;
        }
        const left=v.offsetLeft,top=v.offsetTop;
        if(w!==lastW || h!==lastH || left!==lastLeft || top!==lastTop){
          const x=(w-Math.min(w,h*v.videoWidth/1080))/2;
          const y=(h-Math.min(h,w*1080/v.videoWidth))/2;
          Object.assign(canvas.style,{left:left+x+'px',top:top+y+'px',width:w-2*x+'px',height:h-2*y+'px'});
          canvas.style.setProperty('width',w-2*x+'px','important');
          canvas.style.setProperty('height',h-2*y+'px','important');
          lastW=w;lastH=h;lastLeft=left;lastTop=top;
        }
        const filtering=!cooldown;
        if(fresh)missed++;
        pair=fresh=false;
        history=filtering;
        if(filtering){
          pair=fresh=config.interpolate && continuous && !level && stable>=24 &&
            period>1.08*interval && now>=backoff;
          expected=m.expectedDisplayTime;
          gpu.upload(v,continuous,level,pair);
          if(pair){
            if(anchor)anchor+=duration;
          }else{
            anchor=0;draw();
          }
        }else canvas.style.display='none';
        inputs++;
        const elapsed=now-since;
        if(elapsed>=1200){
          const quality=v.getVideoPlaybackQuality();
          const total=quality.totalVideoFrames-baseline.totalVideoFrames;
          const dropped=quality.droppedVideoFrames-baseline.droppedVideoFrames;
          baseline=quality;
          // Decode drops and JS callback starvation can occur independently.
          // Monitor the native player while cooling down; avoid upload or GL work.
          const gpuMs=gpu.timing?.()??null;
          const queueBusy=outputs>10 && (pressure>outputs*.22 ||
            (gpuMs && period>0 && gpuMs>Math.max(10,period*.80)));
          const busy=!lowTicks && total>10 && (dropped/total>.035 || inputs<total*.88 || queueBusy);
          const critical=!lowTicks && total>10 && (dropped/total>.25 || inputs<total*.55);
          const measuredLevel=level;
          if(generated && (queueBusy || (busy && slow>=1) || pressure>Math.max(4,outputs*.06))){
            backoff=now+1200;
          }
          slow=busy ? slow+1 : 0;
          severe=critical ? severe+1 : 0;
          healthy=total>10 && inputs>=total*.94 && dropped/total<.015 && !queueBusy ? healthy+1 : 0;
          if(cooldown){
            if(now>=cooldown && healthy>=3){
              cooldown=0;
              setQuality(1);
              period=0;lastTime=lastCount=undefined;
            }
          }else if(slow>=2 && (outputs || history)){
            if(severe>=2 || level===2){
              cooldown=now+retryDelay;
              retryDelay=Math.min(retryDelay*2,60000);
              setQuality(level);
              canvas.style.display='none';
            }else setQuality(level+1);
          }else if(level && healthy>=8)setQuality(level-1);
          else if(healthy>=20)retryDelay=5000;
          const rate=n=>Math.round(n*1000/elapsed);
          const size=height>1080?(generated && webgpu?'저지연 확대 ':'FSR ')+width+'×'+height:'기본 크기';
          const sharpness=filtering?config.sharpness:0;
          status=gpu.name+' · '+['정밀','균형','경량'][measuredLevel]+' · '+size+(sharpness?' · 선명도 '+sharpness+'%':'')+' · 입력 약 '+rate(inputs)+' fps';
          if(config.interpolate)status+=' · '+rate(ticks)+' Hz · 출력 '+rate(outputs)+' fps · 보간 '+(generated?'화면 동기화':'대기');
          if(gpuMs && outputs)status+=' · GPU '+gpuMs+' ms';
          if(cooldown)status=(ticks?'브라우저 약 '+rate(ticks)+' Hz · ':'')+'원본 재생 · 안정되면 자동 재시도';
          if(total>0)status+=' · 원본 누락 '+dropped+'/'+total;
          if(!outputs && !cooldown)status+=' · 원본 재생';
          canvas.dataset.cqStats=JSON.stringify({version,backend:gpu.name,level:measuredLevel,pressure,gpuMs,limited,cooldown:!!cooldown,easu:height>1080,sharpness,hz:rate(ticks),input:rate(inputs),draw:rate(outputs),dropped,total,generated:rate(generated),missed,ageMs:ageSamples?ageSum/ageSamples:null,ageMax,ageSamples,phaseLeadMs:leadSamples?leadSum/leadSamples:null});
          ageSum=ageSamples=ageMax=leadSum=leadSamples=0;
          since=now;inputs=outputs=ticks=pressure=generated=missed=0;
        }
        schedule();
      }
      function schedule(){
        frame=v.requestVideoFrameCallback((now,m)=>{try{update(now,m)}catch(e){fail(e)}});
      }
      schedule();
    }catch(e){fail(e)}
  }

  function check(){
    if(!active())return;
    if(route!==location.pathname){
      route=location.pathname;
      failed=null;
      stop('방송 전환 중');
    }
    if(!config.upscale){observe(null);return stop('영상 보정 꺼짐')}
    if(document.hidden || !location.pathname.slice(1)){
      observe(null);return stop('라이브 화면 대기 중');
    }
    const v=[...document.querySelectorAll(selector)].filter(el=>!el.closest(excludedContainers) &&
      !el.paused && el.readyState>=2 && el.clientWidth && el.clientHeight &&
      el.checkVisibility({opacityProperty:true,visibilityProperty:true}))
      .sort((a,b)=>b.clientWidth-a.clientWidth)[0];
    observe(v);
    if(outside)return stop('화면 밖 · 원본 재생');
    if(!v || v.videoWidth!==1920 || v.videoHeight!==1080)return stop(v ? '원본 '+v.videoWidth+'×'+v.videoHeight+' · 1080p 대기 중' : '1080p 라이브 재생 대기 중');
    if(document.pictureInPictureElement===v || document.fullscreenElement===v || v.mediaKeys)
      return stop('현재 재생 모드에서는 원본 표시');
    if(v===failed?.v)return stop(failed.message);
    if(!v.requestVideoFrameCallback)return stop('프레임 처리 미지원');
    if(session?.v===v && session.canvas.isConnected)return;
    if(v.parentElement?.querySelector('canvas[data-ff-renderer]') && !session)
      return stop('이 플레이어에서 다른 보정기가 작동 중입니다');
    stop('시작 중');
    start(v);
  }
  const receivedChange=new Set();
  chrome.runtime.onMessage.addListener((msg,s,reply)=>{if(msg==='render-status')reply(status);
    if(msg==='ff-monitor'){
      const c=session?.canvas;
      const stats=c?.dataset.cqStats ? JSON.parse(c.dataset.cqStats) : null;
      reply({status,stats,width:c?.width,height:c?.height,version});
    }});
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area!=='local' || !Object.keys(cqSettings.video).some(k=>k in changes) || !active())return;
    for(const k of Object.keys(changes))receivedChange.add(k);
    for(const k of Object.keys(cqSettings.video))if(changes[k])config[k]=changes[k].newValue??cqSettings.video[k];
    failed=null;
    stop('설정 변경 중');check();
  });
  chrome.storage.local.get(cqSettings.video).then(s=>{
    if(!active())return;
    for(const k of Object.keys(cqSettings.video))if(!receivedChange.has(k))config[k]=s[k]??cqSettings.video[k];
    checkTimer=setInterval(check,750);
    document.addEventListener('visibilitychange',check);
    document.addEventListener('fullscreenchange',check);
    check();
  }).catch(err=>{if(active())console.warn('숲지기',err.message)});
})();
