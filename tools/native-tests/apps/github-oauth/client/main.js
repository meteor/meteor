import { Meteor } from "meteor/meteor";
import { ServiceConfiguration } from "meteor/service-configuration";
import { Tracker } from "meteor/tracker";

Meteor.startup(() => {
  const login = document.getElementById("github-login");
  const verify = document.getElementById("github-verify");
  const result = document.getElementById("github-result");

  Tracker.autorun(() => {
    const userId = Meteor.userId();
    const config = ServiceConfiguration.configurations.findOne({ service: "github" });
    const ready = Meteor.status().connected && Boolean(config?.clientId);
    login.hidden = !ready || Boolean(userId);
    verify.hidden = !ready || !userId;
    document.getElementById("logout").hidden = !userId;
    document.getElementById("state").textContent = userId ? "signed in" : "signed out";
    result.textContent = "";
  });

  document.getElementById("logout").addEventListener("click", () => Meteor.logout());
  login.addEventListener("click", () => {
    Meteor.loginWithGithub((error) => {
      if (error) result.textContent = "GitHub sign-in did not complete";
    });
  });

  verify.addEventListener("click", async () => {
    const userId = Meteor.userId();
    try {
      const username = await Meteor.callAsync("currentGithubUsername");
      if (userId === Meteor.userId()) {
        result.textContent = username ? `Verified GitHub user ${username}` : "No linked GitHub user";
      }
    } catch {
      result.textContent = "Could not verify the GitHub session";
    }
  });
});
