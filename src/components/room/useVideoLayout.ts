import { useEffect, useState } from "react";

import {
  detectDisplayAspectRatio,
  isMobileRoomDevice,
  type VideoAspectRatioKey,
} from "@/lib/room/media";

export interface VideoLayoutState {
  aspectRatio: VideoAspectRatioKey;
  isMobile: boolean;
}

const INITIAL_LAYOUT: VideoLayoutState = {
  aspectRatio: "4:3",
  isMobile: false,
};

export function useVideoLayout(): VideoLayoutState {
  const [layout, setLayout] = useState<VideoLayoutState>(INITIAL_LAYOUT);

  useEffect(() => {
    const update = () => {
      const next: VideoLayoutState = {
        aspectRatio: detectDisplayAspectRatio(),
        isMobile: isMobileRoomDevice(),
      };
      setLayout((previous) =>
        previous.aspectRatio === next.aspectRatio &&
        previous.isMobile === next.isMobile
          ? previous
          : next,
      );
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
    };
  }, []);

  return layout;
}
