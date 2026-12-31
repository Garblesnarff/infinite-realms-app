import { createContext } from 'react';

/** True while the last page of a finished one-shot is on the screen: that story does not go on. */
export const StoryEndedContext = createContext(false);
