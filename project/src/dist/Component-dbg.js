sap.ui.define(
	["sap/ui/core/UIComponent",
	"victoria/models/models",
	"sap/ui/model/json/JSONModel","sap/ui/core/routing/HashChanger"],
	function(UIComponent, Models,JSONModel,HashChanger){
		return UIComponent.extend("victoria.Component",{
			//includes metadata of app e.g. themes, router config, app name, version etc.
			metadata: {
				"manifest": "json"
			},

			//initialization needs to be done
			init: function(){
				//we must call the base class constructor to
				//initialize the readymade features
				// browser.driver.navigate().refresh();
        // browser.loadUI5Dependencies()
				HashChanger.getInstance().replaceHash("");
				sap.ui.core.UIComponent.prototype.init.apply(this);

     			var oRouter = this.getRouter();
				// Biller users may only open the tag billing pages.
				// parse() runs before any target view is created, so a forbidden page is never instantiated
				var fnParse = oRouter.parse;
				var that = this;
				oRouter.parse = function(sHash) {
					if (that._isBiller() && that._billerPages.indexOf(sHash) < 0) {
						HashChanger.getInstance().replaceHash("TagPrint");
						return;
					}
					return fnParse.apply(this, arguments);
				};
				oRouter.attachRouteMatched(this._guardBillerRoute, this);
				oRouter.attachBypassed(this._guardBillerRoute, this);
				//Router will read manifest.json accordingly create view object
				oRouter.initialize();
			},

			// pages (route hashes) a Biller may open; anything else goes back to TagPrint
			_billerPages: ["TagPrint", "TagBillSearch"],

			_isBiller: function() {
				return this.getModel("local").getProperty("/Role") === "Biller";
			},

			// fallback check after a route matched, and hides the master list
			_guardBillerRoute: function() {
				if (!this._isBiller()) {
					return;
				}
				var sHash = HashChanger.getInstance().getHash();
				if (this._billerPages.indexOf(sHash) < 0) {
					this.getRouter().navTo("TagPrint", {}, true);
					return;
				}
				this.hideMasterForBiller();
			},

			// Biller works full screen on the detail page: no master list, no master button, no swipe
			hideMasterForBiller: function() {
				var oSplitApp = this._oSplitApp;
				if (!oSplitApp || this.getModel("local").getProperty("/Role") !== "Biller") {
					return;
				}
				if (!sap.ui.Device.system.phone) {
					// on phone master and detail share one container, so only desktop/tablet get the class
					oSplitApp.addStyleClass("tpBillerMode");
					if (oSplitApp.getMode() !== "HideMode") {
						oSplitApp.setMode("HideMode");
					}
				}
				oSplitApp.hideMaster();
			},
			//create the object of starting view - App.view.xml
			// createContent: function(){

			// 	// var oAppView = new sap.ui.view({
			// 	// 	viewName: "victoria.view.App",
			// 	// 	id: "idAppView",
			// 	// 	type: sap.ui.core.mvc.ViewType.XML
			// 	// });

			// 	//Global model will only be available if set at App view level
			// 	//var oModel = Models.createFruitModel();
			// 	//oAppView.setModel(oModel);

			// 	//Killed the dependency from index.html and instantiating views here
			// 	// var oView1 = new sap.ui.view({
			// 	// 	id: "idView1",
			// 	// 	viewName: "victoria.view.View1",
			// 	// 	type: sap.ui.core.mvc.ViewType.XML
			// 	// });

			// 	// var oView2 = new sap.ui.view({
			// 	// 	id: "idView2",
			// 	// 	viewName: "victoria.view.View2",
			// 	// 	type: sap.ui.core.mvc.ViewType.XML
			// 	// });

			// 	// oAppView.byId("idSplitApp").addMasterPage(oView1);
			// 	// oAppView.byId("idSplitApp").addDetailPage(oView2);

			// 	// return oAppView;

			// },
			//clean-up code when we close app it will be called
			destroy: function(){}
		});
	}
);
