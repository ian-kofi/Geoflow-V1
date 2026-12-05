import { createContext, useContext } from 'react';

/**
 * Actions on the editor as a whole that a node can trigger from inside itself, such as
 * opening the Map tab zoomed to its result, or the output window for a node. App.jsx provides
 * the real functions.
 */
export const UiContext = createContext({ showOnMap: () => {}, openOutput: () => {}, openMap: () => {}, editSteps: () => {} });

export const useUi = () => useContext(UiContext);
