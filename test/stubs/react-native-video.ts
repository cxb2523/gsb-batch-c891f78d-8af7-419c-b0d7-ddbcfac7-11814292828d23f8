import React from 'react';

// Records the props of every rendered <Video /> so tests can observe which
// source/drm/textTracks the player would use for each manifest.
export const videoPropsLog: any[] = [];

export const __resetVideoPropsLog = () => {
	videoPropsLog.length = 0;
};

export const DRMType = {
	FAIRPLAY: 'fairplay',
	WIDEVINE: 'widevine',
};

export const TextTrackType = {
	VTT: 'text/vtt',
	SRT: 'application/x-subrip',
};

export const SelectedVideoTrackType = {
	RESOLUTION: 'resolution',
	AUTO: 'auto',
};

export const PosterResizeModeType = {
	CENTER: 'center',
	COVER: 'cover',
	REPEAT: 'repeat',
	STRETCH: 'stretch',
	CONTAIN: 'contain',
};

const ReactVideo = React.forwardRef((props: any, _ref: any) => {
	videoPropsLog.push(props);
	return null;
});

export default ReactVideo;
