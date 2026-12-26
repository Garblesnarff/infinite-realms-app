import React from 'react';

import { tableImageUrl } from './image-url';

/** Pixels to ask the store for: three times the CSS size of the place, for a phone screen. */
export type PicturePixels = readonly [width: number, height: number];

/**
 * The resized copy of a stored picture, and the original after `smallFailed()`. A URL that is not
 * of the picture store has no resized copy and stays as it is. `smallFailed()` answers false when
 * the original failed too: then the place shows what it shows without a picture.
 */
export function useSmallPicture<Source extends string | null | undefined>(
  source: Source,
  [width, height]: PicturePixels,
  resize: 'cover' | 'contain' = 'cover',
): { src: Source | string; smallFailed: () => boolean } {
  const [failed, setFailed] = React.useState<string | null>(null);
  const small = tableImageUrl(source ?? null, width, height, resize);
  const useSmall = small !== null && small !== failed;
  return {
    src: useSmall ? small : source,
    smallFailed: () => {
      if (useSmall) setFailed(small);
      return useSmall;
    },
  };
}

/** The same for a CSS background, which reports no error: a second request object listens for it. */
export function useSmallBackground(
  source: string | null,
  pixels: PicturePixels,
  resize: 'cover' | 'contain' = 'cover',
): string | null {
  const { src, smallFailed } = useSmallPicture(source, pixels, resize);
  const onFailed = React.useRef(smallFailed);
  onFailed.current = smallFailed;
  React.useEffect(() => {
    if (!src || src === source) return undefined;
    const probe = new Image();
    probe.onerror = () => onFailed.current();
    probe.src = src;
    return () => {
      probe.onerror = null;
    };
  }, [src, source]);
  return src;
}

type SmallPictureProps = Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt'> & {
  source: string;
  alt: string;
  pixels: PicturePixels;
  resize?: 'cover' | 'contain';
};

/** An `<img>` for a small place. `onError` runs only when the original failed as well. */
export function SmallPicture({
  source,
  alt,
  pixels,
  resize,
  onError,
  ...rest
}: SmallPictureProps): React.JSX.Element {
  const { src, smallFailed } = useSmallPicture(source, pixels, resize);
  return (
    <img
      {...rest}
      src={src}
      alt={alt}
      onError={(event) => {
        if (!smallFailed()) onError?.(event);
      }}
    />
  );
}
