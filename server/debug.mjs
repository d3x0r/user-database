// Tracing that was written while this was being built.  Quiet unless UDB_DEBUG is set
// in the environment, or `debug:true` in the config file.
import {config} from "./config.mjs";
export const debug = ( process.env.UDB_DEBUG || config.debug ) ? console.log.bind( console ) : ()=>{};
