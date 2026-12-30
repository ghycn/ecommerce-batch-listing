export const webDebug = import.meta.env.DEV && import.meta.env.MODE === 'web';
export const webDrafts = webDebug && import.meta.env.GOODS_WEB_DRAFTS === true;
export const webSimulation = webDebug && !webDrafts;
