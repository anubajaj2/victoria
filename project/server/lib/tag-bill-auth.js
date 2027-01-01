'use strict';

/**
 * Role check for the tag bill services (TagBillItem / TagBillHistory remote methods).
 * The caller must be logged in (model ACL) and its AppUser.Role must be one of ROLES.
 */
var ROLES = ['Admin', 'Biller'];

module.exports = function checkTagBillRole(app, req, cb) {
	var userId = req && req.accessToken ? String(req.accessToken.userId) : null;
	var deny = function() {
		var err = new Error('You are not authorized to use tag billing');
		err.statusCode = 403;
		cb(err);
	};
	if (!userId) {
		return deny();
	}
	// Compared in JS: the mongo connector turns a 24-hex TechnicalId in a where clause into an ObjectId,
	// which does not match TechnicalId stored as a string (the login screen matches the same way)
	app.models.AppUser.find({ fields: { TechnicalId: true, Role: true } }, function(err, appUsers) {
		if (err) return cb(err);
		var appUser = appUsers.filter(function(u) { return String(u.TechnicalId) === userId; })[0];
		if (!appUser || ROLES.indexOf(appUser.Role) < 0) {
			return deny();
		}
		cb(null, appUser.Role);
	});
};
