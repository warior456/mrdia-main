const fs = require("fs");
const FileScanner = require("../../functions/FileScanner");

module.exports = async (DiscordClient, RootPath) => {
    const ScannedFiles = await FileScanner(`${RootPath}/src/commands/modals`)
        ScannedFiles.forEach(File => {
            if (fs.statSync(File).isDirectory()) return;
            const ModalForms = require(File)
            if (ModalForms.ignore) return;
            else DiscordClient.modalForms.set(ModalForms.name, ModalForms)
        });
}