// The simulation supplies world-space metres, box transforms and objective geometry.
const cross = ([a,b,c], [x,y,z]) => [b*z-c*y,c*x-a*z,a*y-b*x];
const dot = (a,b) => a.reduce((sum,v,i) => sum+v*b[i],0);
const unit = a => a.map(v => v/Math.hypot(...a));
const surfaces = [[.35,.31,.26],[.43,.45,.23],[.48,.46,.40],[.31,.26,.17],
    [.20,.48,.52],[.80,.68,.42],[.86,.90,.92],[.59,.77,.83]];
const identity = [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];

export async function renderer(canvas, api) {
    const gl = canvas.getContext('webgl2',{alpha:false});
    if (!gl) throw Error('WebGL 2 is required to play.');
    const response=await fetch('./world-styles.glsl');
    if (!response.ok) throw Error('Cannot load world materials');
    const materials=await response.text();
    const program=gl.createProgram();
    const vertex=`#version 300 es
        layout(location=0) in vec3 position; layout(location=1) in vec4 color;
        layout(location=2) in vec3 normal; layout(location=3) in float material;
        uniform mat4 camera; uniform vec3 eye; uniform int pass;
        out vec4 tint; out vec3 n,world; out float kind; out vec2 wet;
        void main(){
            tint=color; n=normal; world=position; kind=material;
            wet=vec2(material==3.0?1.0:0.0,material==4.0?1.0:0.0);
            vec3 point=position;
            if(pass==2) point+=normal*clamp(distance(point,eye)*0.0019,0.018,0.11);
            if(pass==3){
                vec2 xy=vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.0-1.0;
                vec4 dest=inverse(camera)*vec4(xy,0.8,1.0);
                world=dest.xyz/dest.w-eye; gl_Position=vec4(xy,1,1);
            } else gl_Position=camera*vec4(point,1);
        }`;
    const fragment=`#version 300 es
        precision highp float; precision highp int;
        in vec4 tint; in vec3 n,world; in float kind; in vec2 wet;
        uniform vec3 eye; uniform int style,pass; uniform float time;
        out vec4 pixel;
        #define PRISM_ATAN2 atan
        ${materials}
        void main(){
            if(pass==1){pixel=tint;return;}
            if(pass==2){pixel=vec4(displayColor(vec3(0.013,0.012,0.028)),1);return;}
            if(pass==3){pixel=vec4(illustratedSky(style,normalize(world),time),1);return;}
            if(kind < -1.5){pixel=vec4(displayColor(tint.rgb),1);return;}
            vec3 normal=normalize(n);
            if(style!=0){
                vec3 paint=illustratedSurface(style,tint.rgb,kind,normal,eye-world,world,time);
                float coverage=wet.x+wet.y;
                if(coverage>0.0){
                    vec3 liquid=illustratedWater(style,world,wet.y/coverage,time);
                    paint=mix(paint,liquid,0.78*coverage);
                }
                pixel=vec4(paint,1);return;
            }
            float lighting=0.55+0.45*max(dot(normal,normalize(vec3(0.35,0.8,0.45))),0.0);
            pixel=vec4(tint.rgb*lighting,1);
        }`;
    for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
        const shader=gl.createShader(type);
        gl.shaderSource(shader,source);gl.compileShader(shader);
        if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader));
        gl.attachShader(program,shader);
    }
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const uniform=name=>gl.getUniformLocation(program,name);
    const matrix=uniform('camera'), pass=uniform('pass'), worldStyle=uniform('style');
    const eyeUniform=uniform('eye'), timeUniform=uniform('time');
    const buffer=()=>({id:gl.createBuffer(),count:0});
    function upload(buf,data,stride=10) {
        gl.bindBuffer(gl.ARRAY_BUFFER,buf.id);
        gl.bufferData(gl.ARRAY_BUFFER,data instanceof Float32Array?data:new Float32Array(data),gl.DYNAMIC_DRAW);
        buf.count=data.length/stride;
    }
    function draw(buf,overlay=false,count=buf.count) {
        gl.bindBuffer(gl.ARRAY_BUFFER,buf.id);
        const stride=overlay?28:40;
        for(let i=0;i<4;i++){
            if(overlay && i>1)gl.disableVertexAttribArray(i);
            else gl.enableVertexAttribArray(i);
        }
        gl.vertexAttribPointer(0,3,gl.FLOAT,false,stride,0);
        gl.vertexAttribPointer(1,overlay?4:3,gl.FLOAT,false,stride,12);
        if(!overlay){
            gl.vertexAttribPointer(2,3,gl.FLOAT,false,stride,24);
            gl.vertexAttribPointer(3,1,gl.FLOAT,false,stride,36);
        }
        gl.drawArrays(gl.TRIANGLES,0,count);
    }
    const sample=api.web_buffer(8), counts=api.web_buffer(8);
    const geometry=api.web_buffer(2048*28), basis=api.web_buffer(64);
    const floats=(ptr,n)=>new Float32Array(api.memory.buffer,ptr,n);
    const countAt=ptr=>new Uint32Array(api.memory.buffer,ptr,1)[0];
    function ground(x,z) {
        api.sr_tvos_sample_world(sample,x,z);
        return floats(sample,1)[0];
    }
    const terrain=buffer(), scenery=buffer(), vehicles=buffer(), goal=buffer();
    let previousCell='';
    function landscape(x,z,style) {
        const cx=Math.round(x/64)*64, cz=Math.round(z/64)*64;
        const cell=[cx,cz,api.sr_tvos_terrain_key(),style===2].join('/');
        if(cell===previousCell) return;
        previousCell=cell;
        const points=[], mesh=[], radius=32, step=8, stride=2*radius+1;
        for(let j=-radius;j<=radius;j++) for(let i=-radius;i<=radius;i++) {
            const px=cx+i*step,pz=cz+j*step,h=ground(px,pz);
            const kind=countAt(sample+4);
            points.push([px,h,pz,...surfaces[kind],kind]);
        }
        for(let j=0;j<stride-1;j++) for(let i=0;i<stride-1;i++){
            const a=j*stride+i,b=a+1,c=a+stride,d=c+1;
            const normal=unit([points[a][1]-points[b][1],step,points[a][1]-points[c][1]]);
            for(const k of [a,b,c,c,b,d]){
                const [x,y,z,r,g,blue,kind]=points[k];
                mesh.push(x,y,z,r,g,blue,...normal,kind);
            }
        }
        upload(terrain,mesh);
        const ptr=api.sr_scenery_mesh(cx,cz,style,counts);
        upload(scenery,floats(ptr,countAt(counts)*10));
    }
    const view=api.web_buffer(api.web_chase_view_size());
    return function render() {
        const scale=Math.min(devicePixelRatio,1.5);
        const w=Math.max(1,Math.round(canvas.clientWidth*scale)),height=Math.max(1,Math.round(canvas.clientHeight*scale));
        if(canvas.width!==w || canvas.height!==height){canvas.width=w;canvas.height=height;}
        gl.viewport(0,0,w,height);
        api.sr_chase_view(view,w/height);
        const snapshot=floats(view,10);
        const eye=snapshot.slice(0,3), aim=snapshot.slice(3,6);
        const [x,,z]=snapshot.slice(7);
        const forward=unit(aim.map((v,i)=>v-eye[i]));
        const right=unit(cross(forward,[0,1,0])), vertical=cross(right,forward);
        api.sr_tvos_view_plane(...forward,-dot(forward,eye),...eye);
        const sy=1/Math.tan(snapshot[6]/2), sx=sy*height/w;
        const near=.1, far=1800, depth=(far+near)/(far-near), translation=dot(forward,eye);
        const camera=[];
        for(let i=0;i<3;i++) camera.push(right[i]*sx,vertical[i]*sy,forward[i]*depth,forward[i]);
        camera.push(-dot(right,eye)*sx,-dot(vertical,eye)*sy,-translation*depth-2*near*far/(far-near),-translation);
        gl.uniformMatrix4fv(matrix,false,camera);
        gl.clearColor(.58,.76,.84,1); gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST);
        const style=api.sr_world_style();
        gl.uniform1i(worldStyle,style);
        gl.uniform3fv(eyeUniform,eye);
        gl.uniform1f(timeUniform,performance.now()/1000);
        gl.uniform1i(pass,0);
        landscape(x,z,style); draw(terrain); draw(scenery);
        const ptr=api.sr_scene_mesh(counts,counts+4);
        upload(vehicles,floats(ptr,countAt(counts)*10)); draw(vehicles);
        if(style===2){
            gl.uniform1i(pass,2);gl.enable(gl.CULL_FACE);gl.cullFace(gl.FRONT);
            draw(vehicles,false,countAt(counts+4));gl.disable(gl.CULL_FACE);
        }
        if(style){
            gl.uniform1i(pass,3);gl.depthFunc(gl.LEQUAL); gl.depthMask(false);
            gl.drawArrays(gl.TRIANGLES,0,3);gl.depthMask(true);gl.depthFunc(gl.LESS);
        }
        gl.uniform1i(pass,1);
        floats(basis,6).set([...right,...vertical]);
        const n=api.sr_tvos_cargo_geometry(basis,basis+12,geometry,2048);
        gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
        upload(goal,floats(geometry,n*7),7); draw(goal,true);
        floats(basis,16).set(camera);
        const pointer=api.sr_tvos_goal_vertices(basis,w,height,geometry,2048);
        gl.disable(gl.DEPTH_TEST); gl.uniformMatrix4fv(matrix,false,identity);
        upload(goal,floats(geometry,pointer*7),7); draw(goal,true);
        gl.disable(gl.BLEND);
    };
}
