import { useContext, memo } from "react";
import { Context } from "../Provider";
import Track from "./Track";

const TrackList = ({ currentStepID, playTrack }) => {
  const {
    sequence: { trackList, noteCount },
  } = useContext(Context);
  const content = trackList.map((track, trackID) => {
    const { title, onNotes } = track;

    return (
      <Track
        key={title}
        trackID={+trackID}
        currentStepID={currentStepID}
        title={title}
        noteCount={noteCount}
        onNotes={onNotes}
        playTrack={playTrack}
      />
    );
  });

  return <div className="track-list">{content}</div>;
};

export default memo(TrackList);
