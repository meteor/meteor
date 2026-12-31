// Checks if an update to a module can be applied with HMR.
// - checked: Set filled with the ids of the modules that need to re-run
// - importedBy: maps module ids to a Set of ids of the modules that import it
// - canAcceptUpdate: returns if the module accepts updates, or null if that
//   depends on the modules that import it
exports.checkModuleAcceptsUpdate = function (
  moduleId, checked, importedBy, canAcceptUpdate
) {
  var accepted = new Set();
  // Maps ids of checked modules to the checked modules they import
  var imports = Object.create(null);

  // Returns false if it finds a module that can not be updated
  function visit(id) {
    checked.add(id);

    var moduleAccepts = id === '/' ? false : canAcceptUpdate(id);
    if (moduleAccepts) {
      accepted.add(id);
    }
    if (moduleAccepts !== null) {
      return moduleAccepts;
    }

    // The module did not accept the update. If the update is accepted depends
    // on if the modules that imported this module accept the update.
    return Array.from(importedBy[id]).every(function (importerId) {
      if (importerId === '/' && importedBy[id].size > 1) {
        // This module was eagerly required by Meteor.
        // Meteor won't know if the module can be updated
        // but we can check with the other modules that imported it.
        return true;
      }

      imports[importerId] = imports[importerId] || [];
      imports[importerId].push(id);

      // Already checked importers are either a circular dependency
      // or were reached through another module they import
      return checked.has(importerId) || visit(importerId);
    });
  }

  if (!visit(moduleId)) {
    return false;
  }

  // Each checked module must lead to one that accepts the update. Modules in a
  // circular dependency might not. This also iterates the ids it adds.
  accepted.forEach(function (acceptedId) {
    (imports[acceptedId] || []).forEach(function (id) {
      accepted.add(id);
    });
  });

  return accepted.size === checked.size;
};
