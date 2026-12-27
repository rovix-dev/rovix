/** Read when the site is built, so a page never says AI models are open before they are. */
export const MODELS_ON = !!(process.env.ROVIX_MODELS_KEY && process.env.ROVIX_MODELS_URL);
