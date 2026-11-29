[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](https://kinescope.io/)

<h1 align="center">React Native Kinescope Player</h1>

## Installation

Using npm:

```sh
npm --save install @kinescope/react-native-kinescope-video react-native-video@^6.19.0 @react-native-async-storage/async-storage
```

Using yarn:

```sh
yarn add @kinescope/react-native-kinescope-video react-native-video@^6.19.0 @react-native-async-storage/async-storage
```

### Known limitations
- Android: subtitles are not displayed with react-native-video 6.16.0 and later because of an upstream regression ([react-native-video#4792](https://github.com/TheWidlarzGroup/react-native-video/issues/4792)).

## Useful resources
- [react-native-video](https://react-native-video.github.io/react-native-video)

### Packages storage
```
// file: android/build.gradle

allprojects {
    repositories {
        jcenter()
    }
}
```

## Install iOS

```
npx pod-install
```

## Props including [react-native-video](https://react-native-video.github.io/react-native-video/component/props)
```
preload?: boolean;
videoId: string;
posterResizeMode?: ImageResizeMode;
externalId?: string;
quality?: QualityTypes;
autoSeekChangeQuality?: boolean; // default: true; iOS only
referer?: string;
drmAuthToken?: string;
```

## Events including [react-native-video](https://react-native-video.github.io/react-native-video/component/events)
```
onManifestLoadStart?: () => void;
onManifestLoad?: (manifest: ManifestEventLoadTypes) => void;
onManifestError?: (error: unknown) => void;
```

### Configurable props

#### videoId
Video ID from https://app.kinescope.io/

#### preload
The video is uploading right away.

#### externalId
For analytics

#### fix TS2786: 'Video' cannot be used as a JSX component.
Add below in .tsconfig.json --> compilerOptions
```
"compilerOptions": {
    "paths": {
      "react": [ "./node_modules/@types/react" ]
    }
 }
```

## Development

```sh
npm install
npm test          # runs the jest suites in __tests__
npm run typecheck # type-checks sources and tests
```

The suites cover the video-switch flow end to end with real components and

- `__tests__/use-manifest.test.tsx` — a stale manifest response/error never
  overrides or reports for the newer `videoId`/`referer`/`drmAuthToken`
  request, a failed load recovers on the next switch, and nothing is written
  after unmount.
- `__tests__/metric-session.test.tsx` — switching video flushes the previous
  session with its own media, rotates `watchingId`, keeps events created during
  the switch in the new session, and unmount performs the final flush and stops
  the timers.

Both suites control request ordering (via a deferred `fetch` mock), so the
"old request arrives late" behaviour is deterministic and does not need a
device or network.

