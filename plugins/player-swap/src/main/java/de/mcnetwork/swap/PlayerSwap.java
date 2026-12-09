package de.mcnetwork.swap;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import net.kyori.adventure.text.minimessage.MiniMessage;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.java.JavaPlugin;

import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Stream;

/**
 * Als ein anderer Spieler einer archivierten Welt spielen.
 *
 * Beim ersten Start werden alle Spielerdaten der Welt (Inventar, Position, XP, Fortschritte, Statistiken)
 * nach plugins/PlayerSwap/originale kopiert. /alsspieler <Name> schickt dich in die Lobby und legt
 * danach die Daten des Spielers auf deine UUID – beim nächsten Betreten bist du genau dort, wo er
 * ausgeloggt hat, mit seinem Inventar. Die Originale bleiben dabei unverändert.
 */
public class PlayerSwap extends JavaPlugin implements Listener {

    private static final MiniMessage MM = MiniMessage.miniMessage();
    /** Unterordner von world/players und die Dateiendung darin. */
    private static final Map<String, String> PARTS = Map.of("data", ".dat", "advancements", ".json", "stats", ".json");

    private Path players;
    private Path originals;
    private Path ownBackup;
    private File namesFile;
    private YamlConfiguration names;
    /** Wer beim Verlassen in welchen Spieler verwandelt werden soll (null = zurück zu sich selbst). */
    private final Map<UUID, Optional<UUID>> pending = new ConcurrentHashMap<>();

    @Override
    public void onEnable() {
        Path root = getServer().getWorlds().get(0).getWorldFolder().toPath().toAbsolutePath();
        while (root != null && !Files.exists(root.resolve("level.dat"))) root = root.getParent();
        if (root == null) {
            getLogger().severe("Weltordner nicht gefunden – PlayerSwap ist aus.");
            return;
        }
        players = root.resolve("players");
        originals = getDataFolder().toPath().resolve("originale");
        ownBackup = getDataFolder().toPath().resolve("eigene");
        namesFile = new File(getDataFolder(), "namen.yml");
        names = YamlConfiguration.loadConfiguration(namesFile);

        try {
            snapshotOriginals();
        } catch (IOException e) {
            getLogger().severe("Spielerdaten konnten nicht gesichert werden: " + e.getMessage());
            return;
        }
        getServer().getMessenger().registerOutgoingPluginChannel(this, "BungeeCord");
        getServer().getPluginManager().registerEvents(this, this);
        getServer().getScheduler().runTaskAsynchronously(this, this::lookupNames);
    }

    /** Einmalig: alle Spielerdaten der Welt als unveränderliche Originale sichern. */
    private void snapshotOriginals() throws IOException {
        if (Files.isDirectory(originals.resolve("data"))) return;
        int count = 0;
        for (Map.Entry<String, String> part : PARTS.entrySet()) {
            Path src = players.resolve(part.getKey());
            Path dst = originals.resolve(part.getKey());
            Files.createDirectories(dst);
            if (!Files.isDirectory(src)) continue;
            try (Stream<Path> files = Files.list(src)) {
                for (Path f : files.filter(p -> p.getFileName().toString().endsWith(part.getValue())).toList()) {
                    Files.copy(f, dst.resolve(f.getFileName()), StandardCopyOption.REPLACE_EXISTING);
                    if (part.getKey().equals("data")) count++;
                }
            }
        }
        getLogger().info(count + " Spieler gesichert (plugins/PlayerSwap/originale).");
    }

    private List<UUID> originalPlayers() {
        List<UUID> list = new ArrayList<>();
        try (Stream<Path> files = Files.list(originals.resolve("data"))) {
            files.map(p -> p.getFileName().toString())
                    .filter(n -> n.endsWith(".dat"))
                    .forEach(n -> {
                        try {
                            list.add(UUID.fromString(n.substring(0, n.length() - 4)));
                        } catch (IllegalArgumentException ignored) {
                            // keine Spielerdatei
                        }
                    });
        } catch (IOException e) {
            getLogger().warning("Originale nicht lesbar: " + e.getMessage());
        }
        return list;
    }

    /** Namen zu den UUIDs bei Mojang nachschlagen (nur fehlende, einmalig). */
    private void lookupNames() {
        HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
        Gson gson = new Gson();
        int found = 0;
        for (UUID uuid : originalPlayers()) {
            if (names.isString(uuid.toString())) continue;
            try {
                HttpRequest request = HttpRequest.newBuilder(URI.create(
                        "https://sessionserver.mojang.com/session/minecraft/profile/" + uuid.toString().replace("-", "")))
                        .timeout(Duration.ofSeconds(8)).GET().build();
                HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
                if (response.statusCode() == 200) {
                    String name = gson.fromJson(response.body(), JsonObject.class).get("name").getAsString();
                    synchronized (this) {
                        names.set(uuid.toString(), name);
                    }
                    found++;
                }
                Thread.sleep(250); // Mojang nicht überlasten
            } catch (IOException | RuntimeException e) {
                getLogger().fine("Name für " + uuid + " nicht gefunden: " + e.getMessage());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
        if (found > 0) {
            synchronized (this) {
                try {
                    names.save(namesFile);
                } catch (IOException e) {
                    getLogger().warning("namen.yml nicht gespeichert: " + e.getMessage());
                }
            }
            getLogger().info(found + " Spielernamen von Mojang geladen.");
        }
    }

    private synchronized String nameOf(UUID uuid) {
        return names.getString(uuid.toString(), uuid.toString());
    }

    /** Name oder UUID (auch nur der Anfang) → Spieler aus der Welt. */
    private UUID find(String input) {
        String query = input.toLowerCase(Locale.ROOT);
        UUID partial = null;
        for (UUID uuid : originalPlayers()) {
            String name = nameOf(uuid).toLowerCase(Locale.ROOT);
            if (name.equals(query) || uuid.toString().equals(query)) return uuid;
            if (partial == null && (name.startsWith(query) || uuid.toString().startsWith(query))) partial = uuid;
        }
        return partial;
    }

    // ---------- Befehl ----------

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (!(sender instanceof Player player)) {
            sender.sendMessage("Nur im Spiel.");
            return true;
        }
        boolean de = "de".equals(player.locale().getLanguage());
        if (args.length == 0 || args[0].equalsIgnoreCase("liste") || args[0].equalsIgnoreCase("list")) {
            Map<String, UUID> sorted = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
            for (UUID uuid : originalPlayers()) sorted.put(nameOf(uuid), uuid);
            player.sendMessage(MM.deserialize((de ? "<gold>Spieler dieser Welt (" : "<gold>Players in this world (") + sorted.size() + "):"));
            player.sendMessage(MM.deserialize("<gray>" + String.join("<dark_gray>, <gray>", sorted.keySet())));
            player.sendMessage(MM.deserialize(de
                    ? "<yellow>/alsspieler <Name> <gray>– als dieser Spieler spielen · <yellow>/alsspieler zurück <gray>– wieder du selbst"
                    : "<yellow>/playas <name> <gray>– play as this player · <yellow>/playas back <gray>– be yourself again"));
            return true;
        }
        String arg = args[0];
        if (arg.equalsIgnoreCase("zurück") || arg.equalsIgnoreCase("zurueck") || arg.equalsIgnoreCase("back")) {
            pending.put(player.getUniqueId(), Optional.empty());
            sendToLobby(player, de ? "<yellow>Du wirst wieder du selbst. Komm gleich zurück auf diesen Server."
                    : "<yellow>You'll be yourself again. Come back to this server in a moment.");
            return true;
        }
        UUID target = find(arg);
        if (target == null) {
            player.sendMessage(MM.deserialize(de ? "<red>Diesen Spieler gibt es in der Welt nicht. <gray>/alsspieler liste"
                    : "<red>No such player in this world. <gray>/playas list"));
            return true;
        }
        pending.put(player.getUniqueId(), Optional.of(target));
        sendToLobby(player, (de ? "<green>Du wirst zu <white>" : "<green>You'll become <white>") + MM.escapeTags(nameOf(target))
                + (de ? "<green>. Betritt diesen Server gleich wieder – du startest an seiner Position mit seinem Inventar."
                : "<green>. Join this server again – you'll start at their position with their inventory."));
        return true;
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        if (args.length != 1) return List.of();
        List<String> options = new ArrayList<>(List.of("liste", "zurück"));
        for (UUID uuid : originalPlayers()) options.add(nameOf(uuid));
        String prefix = args[0].toLowerCase(Locale.ROOT);
        return options.stream().filter(o -> o.toLowerCase(Locale.ROOT).startsWith(prefix)).sorted(String.CASE_INSENSITIVE_ORDER).toList();
    }

    /** Daten tauschen geht nur, wenn man offline ist – deshalb kurz in die Lobby. */
    private void sendToLobby(Player player, String message) {
        player.sendMessage(MM.deserialize(message));
        try {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            DataOutputStream out = new DataOutputStream(bytes);
            out.writeUTF("Connect");
            out.writeUTF("lobby");
            player.sendPluginMessage(this, "BungeeCord", bytes.toByteArray());
        } catch (IOException e) {
            player.kick(MM.deserialize(message));
        }
        // Falls der Proxy nicht weiterleitet: nach 3 Sekunden einfach trennen
        getServer().getScheduler().runTaskLater(this, () -> {
            if (player.isOnline() && pending.containsKey(player.getUniqueId())) player.kick(MM.deserialize(message));
        }, 60L);
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent event) {
        UUID self = event.getPlayer().getUniqueId();
        Optional<UUID> target = pending.remove(self);
        if (target == null) return;
        // Paper speichert die Spielerdaten beim Verlassen – erst danach (nächster Tick) austauschen
        getServer().getScheduler().runTask(this, () -> {
            try {
                if (target.isPresent()) becomePlayer(self, target.get());
                else restoreSelf(self);
            } catch (IOException e) {
                getLogger().severe("Tausch für " + self + " fehlgeschlagen: " + e.getMessage());
            }
        });
    }

    private void becomePlayer(UUID self, UUID target) throws IOException {
        // Eigene Daten einmalig sichern (nicht, wenn man schon als jemand anderes unterwegs ist)
        if (!Files.exists(ownBackup.resolve(self + ".swapped"))) {
            for (Map.Entry<String, String> part : PARTS.entrySet()) {
                Path own = players.resolve(part.getKey()).resolve(self + part.getValue());
                Path backup = ownBackup.resolve(part.getKey()).resolve(self + part.getValue());
                Files.createDirectories(backup.getParent());
                if (Files.exists(own)) Files.copy(own, backup, StandardCopyOption.REPLACE_EXISTING);
                else Files.deleteIfExists(backup);
            }
            Files.writeString(ownBackup.resolve(self + ".swapped"), "");
        }
        for (Map.Entry<String, String> part : PARTS.entrySet()) {
            Path src = originals.resolve(part.getKey()).resolve(target + part.getValue());
            Path dst = players.resolve(part.getKey()).resolve(self + part.getValue());
            Files.createDirectories(dst.getParent());
            Files.deleteIfExists(players.resolve(part.getKey()).resolve(self + part.getValue() + "_old"));
            if (Files.exists(src)) Files.copy(src, dst, StandardCopyOption.REPLACE_EXISTING);
            else Files.deleteIfExists(dst);
        }
        getLogger().info(self + " spielt jetzt als " + nameOf(target) + " (" + target + ").");
    }

    private void restoreSelf(UUID self) throws IOException {
        if (!Files.exists(ownBackup.resolve(self + ".swapped"))) return;
        for (Map.Entry<String, String> part : PARTS.entrySet()) {
            Path backup = ownBackup.resolve(part.getKey()).resolve(self + part.getValue());
            Path dst = players.resolve(part.getKey()).resolve(self + part.getValue());
            Files.deleteIfExists(players.resolve(part.getKey()).resolve(self + part.getValue() + "_old"));
            if (Files.exists(backup)) Files.copy(backup, dst, StandardCopyOption.REPLACE_EXISTING);
            else Files.deleteIfExists(dst);
        }
        Files.delete(ownBackup.resolve(self + ".swapped"));
        getLogger().info(self + " ist wieder er selbst.");
    }
}
