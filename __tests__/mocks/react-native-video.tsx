import React from 'react';

// Runtime enums used by the source. The real values mirror react-native-video.
export const DRMType = {
	CLEARKEY: 'clearkey',
	FAIRPLAY: 'fairplay',
	WIDEVINE: 'widevine',
};

export const TextTrackType = {
	SRT: 'application/x-subrip',
	TTML: 'application/ttml+xml',
	VTT: 'text/vtt',
};

export const SelectedVideoTrackType = {
	AUTO: 'auto',
	DISABLED: 'disabled',
	INDEX: 'index',
	RESOLUTION: 'resolution',
};

export const PosterResizeModeType = {
	CONTAIN: 'contain',
	CENTER: 'center',
	COVER: 'cover',
	NONE: 'none',
	REPEAT: 'repeat',
	STRETCH: 'stretch',
};

// Rendered as a host element so tests can inspect the props the component
// passes to the native player.
const ReactVideo = React.forwardRef((props: any, ref) => {
	React.useImperativeHandle(ref, () => ({seek: () => undefined}));
	return React.createElement('ReactVideo', props);
});

export default ReactVideo;
