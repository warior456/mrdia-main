const fs = require("fs");
const FileScanner = require("../../functions/FileScanner");

module.exports = async (DiscordClient, RootPath) => {
    const ScannedFiles = await FileScanner(`${RootPath}/src/commands/selectMenus`)
        ScannedFiles.forEach(File => {
            if (fs.statSync(File).isDirectory()) return;
            const SelectMenu = require(File)
            if (SelectMenu.ignore) return;
            else DiscordClient.selectMenus.set(SelectMenu.name, SelectMenu)
        });
}