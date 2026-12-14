
// config-login-service.jsox if there is one, else config.jsox, from the working directory.
// A file that is there but cannot be read (a parse error) is said out loud: silently running
// on defaults looks like every setting in it was ignored.
async function load() {
	const base = ( ( process.platform == "win32" ) ? "file://" : "" ) + process.cwd() + "/";
	for( const name of [ "config-login-service.jsox", "config.jsox" ] ) {
		try {
			const found = ( await import( base + name ) ).default;
			console.log( "login server configuration:", name );
			return found;
		} catch( err ) {
			if( !err || ( err.code !== "ERR_MODULE_NOT_FOUND" && err.code !== "ENOENT" ) )
				console.log( "!!! " + name + " could not be read, and is NOT in use:", ( err && err.message ) || err );
		}
	}
	console.log( "login server configuration: none found in", process.cwd(), "- using defaults" );
	return { dsn:"maria-udb" };
}
export const config = await load();


// Where browsers reach this login server: `publicUrls` (a list, for more than one public
// node) or the single `publicUrl`; `publicAddresses` / `publicAddress` are read the same way.
// An entry with no scheme ("host:port") is taken as https.  null when none is set.
// a public address as configured -> an origin; https unless it says otherwise
export function publicAddress( u ) {
	return ( u.includes( "://" ) ? u : "https://" + u ).replace( /[/]+$/, "" );
}

export function publicUrls() {
	const list = [].concat( config.publicUrls || [], config.publicUrl || [], config.publicAddresses || [], config.publicAddress || [] )
		.filter( ( u )=>"string" === typeof u && u )
		.map( ( u )=>publicAddress( u ) )
		.filter( ( u, i, a )=>a.indexOf( u ) === i );
	return list.length ? list : null;
}

// What a service is told when it is registered; publicUrls is left out when none are configured.
export function registerReply( sid ) {
	const reply = { op:"register", ok:true, sid };
	const urls = publicUrls();
	if( urls ) reply.publicUrls = urls;
	return reply;
}
