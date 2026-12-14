
export const config = (await 
		import( ((process.platform=="win32")?"file://":"")+process.cwd()+"/config-login-service.jsox" ).catch(err=>{ 
			return import( ((process.platform=="win32")?"file://":"")+process.cwd()+"/config.jsox" ).catch(err=>{ 
				return {default:{dsn:"maria-udb"}
						, certPath:"."
						, allowGuestServices: false
				}
		})
})).default;

// Where browsers reach this login server: `publicUrls` (a list, for more than one public
// node) or the single `publicUrl`.  null when neither is set.
export function publicUrls() {
	const list = [].concat( config.publicUrls || [], config.publicUrl || [] )
		.filter( ( u, i, a )=>"string" === typeof u && u && a.indexOf( u ) === i );
	return list.length ? list : null;
}

// What a service is told when it is registered; publicUrls is left out when none are configured.
export function registerReply( sid ) {
	const reply = { op:"register", ok:true, sid };
	const urls = publicUrls();
	if( urls ) reply.publicUrls = urls;
	return reply;
}
