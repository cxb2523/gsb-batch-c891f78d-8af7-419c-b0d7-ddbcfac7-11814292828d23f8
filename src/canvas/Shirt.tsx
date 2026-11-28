import { useEffect, useRef } from "react";
import { easing } from "maath";
import { useSnapshot } from "valtio";
import { useFrame } from "@react-three/fiber";
import { Decal, useGLTF, useTexture } from "@react-three/drei";
import type { Mesh, MeshStandardMaterial, Texture } from "three";

import state from "../store";

type ShirtNodes = {
  T_Shirt_male: Mesh;
};

type ShirtMaterials = {
  lambert1: MeshStandardMaterial;
};

type DecalTexture = {
  url: string;
  texture: Texture;
};

// Release a decal texture once nothing on the shirt is using it anymore.
// `useTexture.clear` also drops drei's global cache entry, so a later visit to
// the same URL re-creates (and can re-dispose) a fresh texture instead of
// reusing a disposed one.
const releaseDecalTexture = (
  previous: DecalTexture,
  inUse: readonly Texture[],
) => {
  if (inUse.includes(previous.texture)) return;

  useTexture.clear(previous.url);
  previous.texture.dispose();
};

// Keeps track of the texture loaded for one decal slot and disposes the
// previous one when the URL changes. Disposal is skipped when the same URL is
// rendered again, and when the other slot still displays the same texture.
const useDecalTextureLifecycle = (
  url: string,
  texture: Texture,
  inUseTextures: { current: Texture[] },
  onUnmount: (latest: DecalTexture) => void,
) => {
  const previous = useRef<DecalTexture>({ url, texture });
  const latest = useRef<DecalTexture>({ url, texture });
  latest.current = { url, texture };

  useEffect(() => {
    const prior = previous.current;
    const current = { url, texture };
    previous.current = current;

    if (prior.url === url) return;
    releaseDecalTexture(prior, inUseTextures.current);
  }, [url, texture, inUseTextures]);

  const onUnmountRef = useRef(onUnmount);
  onUnmountRef.current = onUnmount;

  // Defer disposal by a tick so React StrictMode's mount/unmount/mount cycle
  // does not release a texture that is immediately reused by the remount.
  const unmountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (unmountTimer.current !== null) {
      clearTimeout(unmountTimer.current);
      unmountTimer.current = null;
    }

    return () => {
      unmountTimer.current = setTimeout(() => {
        unmountTimer.current = null;
        onUnmountRef.current(latest.current);
      }, 0);
    };
  }, []);
};

// Shirt
const Shirt = () => {
  // current state snapshot
  const snap = useSnapshot(state);
  // extract nodes and materials from model
  const { nodes, materials } = useGLTF("/shirt_baked.glb") as unknown as {
    nodes: ShirtNodes;
    materials: ShirtMaterials;
  };

  // load textures
  const logoTexture = useTexture(snap.logoDecal) as Texture;
  const fullTexture = useTexture(snap.fullDecal) as Texture;

  // set anisotropy on the texture itself (map-anisotropy on Decal crashes when map is unset)
  logoTexture.anisotropy = 16;

  // Textures currently bound to the shirt. Both decal slots can point at the
  // same image, and a texture still on screen must never be disposed.
  const inUseTextures = useRef<Texture[]>([]);
  inUseTextures.current = [logoTexture, fullTexture];

  const onUnmount = (latest: DecalTexture) => {
    releaseDecalTexture(latest, []);
  };

  useDecalTextureLifecycle(
    snap.logoDecal,
    logoTexture,
    inUseTextures,
    onUnmount,
  );
  useDecalTextureLifecycle(
    snap.fullDecal,
    fullTexture,
    inUseTextures,
    onUnmount,
  );

  // update t-shirt color on snapshot updated
  useFrame((_, delta) =>
    easing.dampC(materials.lambert1.color, snap.color, 0.25, delta),
  );

  // current state
  const stateString = JSON.stringify(snap);

  return (
    <group key={stateString}>
      {/* mesh */}
      <mesh
        castShadow
        geometry={nodes.T_Shirt_male.geometry}
        material={materials.lambert1}
        material-roughness={1}
        dispose={null}
      >
        {/* if full texture is showing on t-shirt */}
        {snap.isFullTexture && (
          <Decal
            position={[0, 0, 0]}
            rotation={[0, 0, 0]}
            scale={1}
            map={fullTexture}
          />
        )}

        {/* if logo is showing on t-shirt */}
        {snap.isLogoTexture && (
          <Decal
            position={[0, 0.04, 0.15]}
            rotation={[0, 0, 0]}
            scale={0.15}
            map={logoTexture}
            depthTest={false}
            // depthWrite is applied at runtime by drei Decal / three mesh props
            {...{ depthWrite: true }}
          />
        )}
      </mesh>
    </group>
  );
};

useGLTF.preload("/shirt_baked.glb");

export default Shirt;
