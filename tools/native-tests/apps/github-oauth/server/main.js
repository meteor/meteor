import { Meteor } from "meteor/meteor";

Meteor.methods({
  async currentGithubUsername() {
    if (!this.userId) throw new Meteor.Error(401, "Sign in first");
    const user = await Meteor.users.findOneAsync(this.userId, {
      fields: { "services.github.username": 1 },
    });
    return user?.services?.github?.username ?? null;
  },
});
