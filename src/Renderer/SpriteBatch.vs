#version 300 es
precision highp float;

// The quad, shared by every sprite
in vec2 aPosition;
in vec2 aTextureCoord;

// One sprite per instance; see SpriteBatch.js for how these are packed
in vec4 aPositionZIndex;  // xyz world position, w zIndex
in vec4 aOffsetSize;      // xy offset, zw size (both in world units)
in vec4 aColor;
in vec4 aUV;              // xy top-left, zw bottom-right, in the texture
in vec4 aAngleDepthShadowCap; // angle (degrees), depth, shadow, full plane depth (0/1)
in vec4 aSource;          // where the pixels are, atlas layer, palette row (see SpriteBatch.js)

out vec2 vTextureCoord;
out vec3 vPenumbra;
out float vBillboardZ;     // depth candidates, see SpriteRenderer.vs
out float vPlaneZ;
flat out vec4 vUV;
flat out vec4 vColor;
flat out float vShadow;
flat out vec3 vSource;    // source, atlas layer, palette row

uniform mat4 uModelViewMat;
uniform mat4 uViewModelMat;
uniform mat4 uProjectionMat;

uniform sampler2D uTerrain;
uniform bool uHasTerrain;
uniform sampler2D uWalk;
uniform bool uHasWalk;

// Same 0-3 diagonal as Loaders/Ground.js. A tile spans two walk cells.
float surface(vec2 p) {
    vec2 grid = clamp(p * 0.5, vec2(0.0), vec2(textureSize(uTerrain,0)) - 0.001);
    vec4 h = texelFetch(uTerrain, ivec2(grid), 0);
    vec2 f = fract(grid);
    return h.x * (1.0-max(f.x,f.y)) + h.w * min(f.x,f.y)
        + h.y * max(f.x-f.y,0.0) + h.z * max(f.y-f.x,0.0);
}

uniform float uCameraZoom;
uniform bool  uDisableDepthCorrection;

// The same as SpriteRenderer.vs, with the per-sprite uniforms read from the instance.
mat4 Project( mat4 mat, vec3 pos) {

    // xyz = x(-z)y + middle of cell (0.5)
    float x =  pos.x + 0.5;
    float y = -pos.z;
    float z =  pos.y + 0.5;

    // Matrix translation
    mat[3].x += mat[0].x * x + mat[1].x * y + mat[2].x * z;
    mat[3].y += mat[0].y * x + mat[1].y * y + mat[2].y * z;
    mat[3].z += (mat[0].z * x + mat[1].z * y + mat[2].z * z);
    mat[3].w += mat[0].w * x + mat[1].w * y + mat[2].w * z;

    // Spherical billboard
    mat[0].xyz = vec3( 1.0, 0.0, 0.0 );
    mat[1].xyz = vec3( 0.0, 1.0, 0.0 );
    mat[2].xyz = vec3( 0.0, 0.0, 1.0 );

    return mat;
}

vec3 getCameraPosition() {
    return (uViewModelMat * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
}

vec3 getCameraForward() {
    return normalize((uViewModelMat * vec4(0.0, 0.0, -1.0, 0.0)).xyz);
}

void main(void) {
    // Rotation, as mat4.rotateZ(-angle) in SpriteRenderer.js
    float angle = -aAngleDepthShadowCap.x / 180.0 * 3.14159265358979;
    float c = cos(angle);
    float s = sin(angle);
    bool projected = aAngleDepthShadowCap.w < 0.0;
    // Keep room for the filter beyond the silhouette's texture rectangle.
    vec2 padding = projected ? min(vec2(0.25), 0.085 / max(abs(aOffsetSize.zw), vec2(0.001))) : vec2(0.0);
    vec2 scaled = aPosition * (1.0 + 2.0 * padding) * aOffsetSize.zw;
    vec4 position = vec4( c * scaled.x - s * scaled.y, s * scaled.x + c * scaled.y, 0.0, 1.0 );
    position.x   += aOffsetSize.x;
    position.y   -= aOffsetSize.y + 0.5;

    vTextureCoord = mix(-padding, 1.0 + padding, aTextureCoord);
    vPenumbra = vec3(0.0);
    vUV = aUV;
    vColor = aColor;
    vSource = aSource.xyz;

    if (projected) {
        // Keep its width across the light, even when viewed down the cast direction.
        vec2 run = vec2(aPositionZIndex.w, aAngleDepthShadowCap.y);
        vec2 slope = vec2(aAngleDepthShadowCap.z, aSource.w);
        vec2 across = normalize(vec2(-run.y, run.x)) * position.x;
        float travel = (position.y + dot(slope, across)) / max(0.35, 1.0 - dot(slope, run));
        vec2 origin = aPositionZIndex.xy + 0.5;
        vec2 delta = across + run * travel;
        float base = -aPositionZIndex.z;
        float y = base + dot(slope, delta);
        float visibility = 1.0;
        // A model stair or balcony has its own walk surface. Sample the
        // tread under each vertex and stop at unsupported cells. Never
        // pull a clipped vertex down to the ground below the balcony.
        if (uHasWalk && uHasTerrain && abs(surface(origin)-base) > 0.22) {
            vec2 target = origin + delta;
            ivec2 cell = ivec2(floor(target));
            float tread = texelFetch(uWalk, clamp(cell, ivec2(0), textureSize(uWalk,0)-1), 0).r;
            float error = tread - y;
            visibility = 1.0 - smoothstep(0.65, 1.45, abs(error));
            if (visibility > 0.0) {
                y = tread - 0.085;
            }
        } else if (uHasTerrain && abs(surface(origin)-base) < 0.45) {
            float groundY = surface(origin + delta);
            float error = groundY - y;
            travel += clamp(error, -0.5, 0.5) * 0.65;
            delta = across + run * travel;
            y = surface(origin + delta);
            // Fade out at discontinuities instead of painting a cliff below.
            visibility = 1.0 - smoothstep(0.5, 1.2, abs(y - base - dot(slope, delta)));
        }
        vec2 ground = origin + delta;
        y -= 0.045;
        float spread = 0.018 + 0.058 * smoothstep(0.0, 2.8, max(position.y,0.0));
        vPenumbra = vec3(spread / max(abs(aOffsetSize.zw), vec2(0.001)), visibility);
        gl_Position = uProjectionMat * uModelViewMat * vec4(ground.x, y, ground.y, 1.0);
        vBillboardZ = gl_Position.z;
        vPlaneZ = gl_Position.z;
        vShadow = -1.0;
        return;
    }

    mat4 modelView = Project(uModelViewMat, aPositionZIndex.xyz);
    vec4 viewPosition = modelView * position;
    vec4 viewCenter   = modelView * vec4( 0.0, 0.0, 0.0, 1.0 );

    gl_Position = uProjectionMat * viewPosition;

    float billboardZ = gl_Position.z;
    float planeZ     = billboardZ;

    vec3 cameraPos     = getCameraPosition();
    vec3 cameraForward = getCameraForward();

    if (!uDisableDepthCorrection) {
        // See SpriteRenderer.vs
        vec3 planePoint = (uViewModelMat * viewCenter).xyz;
        vec3 planeNormal = normalize(vec3(cameraForward.x, 0.0, cameraForward.z));
        if (length(planeNormal) < 0.000001) {
            planeNormal = cameraForward;
        }

        vec3 worldVertex = (uViewModelMat * viewPosition).xyz;
        vec3 rayDir      = normalize(worldVertex - cameraPos);
        float denom      = max(dot(planeNormal, rayDir), 0.000001);
        float dist       = dot(planePoint - cameraPos, planeNormal) / denom;

        vec4 planeClip       = uProjectionMat * (uModelViewMat * vec4(cameraPos + rayDir * dist, 1.0));
        float correctedZBase = planeClip.z * (gl_Position.w / max(planeClip.w, 0.000001));

        planeZ = correctedZBase;
        if (aAngleDepthShadowCap.w > 0.5) {
            billboardZ = planeZ;
        }
    }

    // Min of both taken per fragment, see docs/reference/renderer/sprite-depth.md
    float zOffset = (aPositionZIndex.w * 0.01 + aAngleDepthShadowCap.y) / max(uCameraZoom, 1.0);
    vBillboardZ   = billboardZ - zOffset;
    vPlaneZ       = planeZ - zOffset;
    gl_Position.z = min(vBillboardZ, vPlaneZ);

    vShadow = aAngleDepthShadowCap.z;
}