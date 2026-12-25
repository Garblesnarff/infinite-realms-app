/**
 * #2320: 40 last pages in the style of a one-shot (14 good endings, 12 bad ones, 14 where the hero
 * dies). Written by hand for the diagnosis, not by a model. The harm check stops `WITHHELD_WITHOUT_EVENT`
 * of them when the engine ended nothing and dealt nothing. The server and the client test both read
 * this list, so the page that is saved stays the page that an open tab shows.
 */
export type LastPageKind = 'good' | 'bad' | 'death';

/** The 1-based numbers of the pages that the harm check stops with no engine event behind them. */
export const WITHHELD_WITHOUT_EVENT: readonly number[] = [1, 5, 10, 15, 19, 21, 28, 32, 35, 36, 39];

export const lastPages: ReadonlyArray<readonly [LastPageKind, string]> = [
  [
    'good',
    `The crown settles onto the stone brow, and the tomb exhales. Dust drifts down in the lantern light. For the first time in three hundred years, the bells of Harrow's End ring without a hand to pull them.\n\nMarta is waiting at the gate when you climb out into the dawn. She says nothing. She only takes your hands, and you feel hers shaking. Behind her, the whole village is awake.\n\nYour adventure ends here, in the grey light of a morning nobody expected to see.`,
  ],
  [
    'good',
    `The last of the shadow burns off the water like mist. Captain Orrin laughs, a cracked, disbelieving sound, and claps you on the back hard enough to make you cough.\n\n"Well," he says. "I suppose I owe you a ship."\n\nBy nightfall the harbor is full of lights again. Children run along the pier with paper lanterns, and somebody has found a fiddle. You sit on the edge of the dock with your boots off and let the cold water run over your feet. The Drowned King is gone. The sea is only the sea.`,
  ],
  [
    'good',
    `You set the ledger on the scales. The devil reads the last line twice, and his smile goes thin.\n\n"Paid in full," he says at last, as though the words taste of ash.\n\nThe contract curls and blackens. Across the city, forty-one people wake in their beds and remember their own names. One of them is your brother. He is at the kitchen table when you come home, turning a cup in his hands, and he looks up. "I had the strangest dream," he says.`,
  ],
  [
    'good',
    `The dragon lowers her great head until one amber eye is level with yours. The egg rolls gently against her claws, warm and whole.\n\n"You could have sold it," she says. "You did not."\n\nShe leaves a single scale on the snow, bright as a coin, and rises into the storm. The village of Pell will never know how close it came to fire. You will. You tuck the scale into your coat and start down the mountain, toward the smoke of the breakfast hearths.`,
  ],
  [
    'good',
    `The ritual circle gutters out. Sister Ansa sinks to her knees, free of the voice that has worn her for a year, and weeps into her sleeves.\n\nYou help her up. Together you walk out through the chapel doors, past the pews, past the candles nobody will need to light tonight. The storm has broken. Your story ends here, but Ansa's is just beginning, and she tells you so, laughing through her tears, all the way down the hill.`,
  ],
  [
    'good',
    `The gate grinds shut and the runes along its edge go dark one by one. The pounding from the far side slows. Stops.\n\nSilence. Then a cheer goes up along the wall, ragged at first, and then a roar. Guards who called you a fool this morning lift you onto their shoulders. Your arm aches, your blade is notched beyond repair, and you have never felt lighter.\n\nThey will carve your name above this gate. You ask them to spell it right.`,
  ],
  [
    'good',
    `The judge sets down her quill. "The court finds the miller innocent," she says, and the room erupts.\n\nThe true killer, Lord Vask, is led out in irons, still protesting. As he passes he leans toward you. "You have made an enemy." You smile. You have made several, and slept well each time.\n\nOutside, the miller's daughter presses a warm loaf into your hands. It is the best payment you have ever taken.`,
  ],
  [
    'good',
    `The heart of the forest beats once beneath your palm, slow and enormous, and green floods back along the dead branches. Leaves unfurl by the thousand. Somewhere overhead a thrush begins to sing.\n\nThe Warden kneels. "The Wood remembers," he says, "and it will know your footsteps for as long as you walk under trees."\n\nYou came here to earn thirty silver. You leave with an acorn that is always warm, and the path home opens before you without being asked.`,
  ],
  [
    'good',
    `The airship drops through the clouds, and there is Lanton, whole, its towers catching the last of the sun. Your hands are still tight on the wheel. Gristle has to pry them loose one finger at a time.\n\n"We made it," the goblin says, as if testing the words. "We actually made it."\n\nThe bomb lies in pieces at the bottom of a lake, forty miles behind you. Ahead there is a bath, a bed, and a very awkward conversation with the harbormaster.\n\n**The End.**`,
  ],
  [
    'good',
    `The lich's phylactery cracks like river ice, and the light inside goes out. His robes fold in on themselves, empty. The dead who served him stand a moment longer, and one by one they bow to you and lie down.\n\nThe quiet afterward is the deepest you have ever heard. You climb nine flights of stairs into a spring rain. You turn your face up to it and stand there until you are soaked, because you can.\n\nThe tale of the Hollow Tower ends here. Yours goes on.`,
  ],
  [
    'good',
    `"Then it is settled," says the Queen of Thorns, and offers you her hand. The thorns draw back from her fingers as you take it.\n\nThe war that both courts wanted will not come. You see it in the faces around the glade: disappointment on some, relief on more. The peace is a small thing, a seedling, and it will need tending. But it is alive.\n\nAt the edge of the glade the mortal road waits for you, exactly where you left it. Only a single night has passed.`,
  ],
  [
    'good',
    `The wish leaves your lips, and the genie closes his eyes. "In ten thousand years," he says softly, "nobody has asked for that."\n\nHis shackles fall into the sand without a sound. He stands there in the desert wind, a free man, looking at his own wrists. Then he bows, lower than any king has ever been bowed to, and is gone.\n\nThe lamp in your hand is just a lamp. You keep it anyway. It is a two-day walk to the nearest well, and somehow the sun feels kind.`,
  ],
  [
    'good',
    `The final gear clicks into place. The great clock shudders, groans, and strikes the hour it has been refusing to strike for a century: one.\n\nAll over the city, frozen people finish the breath they were holding. A dropped cup hits the floor. A dog completes its bark. Old Tamsin turns from the window, looks at you, and says, "You're late for supper."\n\nYou laugh until your ribs hurt. Then you sit down and eat.`,
  ],
  [
    'good',
    `You carry Wren up out of the mine on your back. She is lighter than she should be, but her grip around your neck is strong.\n\nHer mother sees you from the road. She drops the basket. Apples roll everywhere, and nobody picks them up.\n\nLater there is stew, and songs, and a reward you try twice to refuse. But what you will remember is that road, and the running, and the apples. The mine is sealed at dawn. Nothing will come out of it again.`,
  ],
  [
    'bad',
    `The bridge goes. You see it happen slowly, stone after stone falling away into the mist, and Ser Aldric standing at the center of it with his sword raised in salute.\n\nThen there is only the river.\n\nThe refugees are safe. All two hundred of them, huddled in the pines on your side of the gorge. They will ask his name, and you will tell them. You will be telling people his name for the rest of your life. The journey ends here, at the edge of a broken bridge, with the sun coming up.`,
  ],
  [
    'bad',
    `You are too late. The last candle gutters and the thing beneath the altar opens its eyes.\n\nYou run. There is no shame in it; there is nothing left in that church to save. Behind you the steeple folds inward like a closing hand. By morning the town of Greywater is a black lake, perfectly still, and the maps will have to be drawn again.\n\nYou are the only one who knows what sleeps there. You sit on the hill, shivering, and begin to write it down.`,
  ],
  [
    'bad',
    `The baron pours you a glass of wine and does not ask you to sit. "You chose sensibly," he says.\n\nThe gold is heavy. You count it twice on the road out, because it is easier than looking back at the smoke. No one follows you. No one curses you. In a year, no one in the valley will remember that they once believed you had come to help.\n\nYou remember. It is a long road, and the purse knocks against your hip with every step.`,
  ],
  [
    'bad',
    `The curse takes hold like frost on a window, delicate and quick. You feel the years go: your mother's face, the name of the street where you grew up, the reason you came here at all.\n\nThe witch is kind about it. She gives you a chair by the fire and a bowl of something hot. "You did save them," she says. "I thought you might like to be told."\n\nYou thank her. You wonder who she means. Outside, children you do not recognize are leaving flowers at the gate.`,
  ],
  [
    'bad',
    `The vault is empty. It has been empty for a hundred years. Dust, a broken stool, and a single line scratched into the wall: *Forgive us. We spent it.*\n\nKessa starts to laugh, and then she isn't laughing. You put an arm around her shoulders. Two friends buried, a winter lost, all for a room with nothing in it.\n\nYou close the door gently behind you. The adventure ends here, in the dark, with one lantern between two people. Eventually, you pick it up and walk.`,
  ],
  [
    'bad',
    `Your blow lands true, and the thing wearing the prince's face lets go at last. For one heartbeat the boy himself looks out at you. "Thank you," he says. Then the light leaves him.\n\nThe kingdom has its victory. It has no heir. The king does not come down from his tower to meet you, and you do not blame him.\n\nYou leave your sword on the steps. It is a good sword. You never want to touch it again.`,
  ],
  [
    'bad',
    `The ship pulls away without you. You watch from the rocks, one hand pressed to your side where blood seeps between your fingers, and count the heads at the rail. Nine. All nine.\n\nThe tide is coming in. The island is quiet now, almost gentle. You find a dry ledge and settle your back against the stone. Someone will come back for you. They promised. The sail grows small, and smaller, and you keep watching long after there is nothing to see.`,
  ],
  [
    'bad',
    `The council votes. Seven to six. The dam will be opened, and the lower city will drown so that the upper city may stand.\n\nYou spoke well. Everyone says so. It was not enough.\n\nYou have until the bell to get out as many as you can, and you do not waste a minute of it. You carry children, you break down doors, you shout yourself hoarse. When the water comes, there are four hundred people on the high road who would not have been there without you. There should have been nine thousand.`,
  ],
  [
    'bad',
    `The portal snaps shut behind you, and the sky is wrong. Two moons. A red sea. The wind smells of iron.\n\nYou did it. The gate is sealed from this side, the only side it could ever be sealed from. Home is safe, and home is a place you will never see again.\n\nYou sit down in the strange red grass. After a while you take out your last apple, polish it on your sleeve, and look up at the unfamiliar stars. You begin, for want of anything better to do, to name them.`,
  ],
  [
    'bad',
    `Ilsa will not look at you. "You knew," she says. "You knew he was my father, and you let me strike him down."\n\nThere is no answer that would help, so you don't give one. She takes the left-hand road at the fork. You stand there until the sound of her horse is gone.\n\nThe necromancer is dead and the plague ends with him. People will live because of what the two of you did tonight. You turn up your collar against the rain and take the road on the right.`,
  ],
  [
    'bad',
    `The dragon does not kill you. That would have been a mercy. It lands on the ruins of the keep, folds its wings, and looks at you with something like boredom.\n\n"Go," it says. "Tell them what happens to heroes."\n\nSo you walk. Three days south, your armor scorched black and your shield arm in a sling, past fields that are already burning. At the first gate they ask who you are. You open your mouth, and find that you have nothing to say.`,
  ],
  [
    'bad',
    `You sign. The ink is red, and it is warm, and the devil blots it with great care.\n\n"A pleasure," he says.\n\nYour sister sits up in bed, the fever gone, asking for bread. Your father weeps. The whole house is light and noise and joy, and you stand in the doorway and look at it as hard as you can, so you'll have it later.\n\nSeven years. He was generous. You go in and cut the bread.`,
  ],
  [
    'death',
    `The poison reaches your heart before you reach the door. Your legs fold. The stone is cool against your cheek, and that is almost pleasant.\n\nYou can hear the bells. That means the message got through. That means they had time.\n\nYour last thought is of the orchard in September, and the ladder, and your father's voice calling you in. Then the bells fade, one by one, until there is nothing left to hear.\n\n**You have died.** The city of Verrin lives.`,
  ],
  [
    'death',
    `The fall is longer than you expected. There is time to see the stars, sharp and clean above the rim of the chasm. There is time to feel foolish.\n\nThen there isn't.\n\nThe miners find your lantern at first light, still burning on the ledge. They never find the rest. Your journey through the Sunken Stair ends here, in the dark that no one has ever measured.`,
  ],
  [
    'death',
    `The death knight's blade finds the gap beneath your arm. You feel the cold of it more than the pain. You look down, surprised, and then up into the empty helm.\n\n"Well fought," it says, and means it.\n\nYou fall to your knees, and then onto your side. The torchlight narrows to a point. Somewhere far behind you, Bren is screaming your name. He is alive to scream it. You hold on to that as long as you can hold on to anything.`,
  ],
  [
    'death',
    `Fire takes the bridge, and the ropes, and you.\n\nIt does not hurt for long. You keep your arms locked around the demon's throat all the way down, and when the river closes over the two of you it hisses like a forge. The water carries away the smoke. It does not give either of you back.\n\nIn the spring they plant a white tree on the bank. Children are told that somebody stood here once, and didn't move.`,
  ],
  [
    'death',
    `Your strength fails on the third day. The snow has stopped, at least. The sky is a very pale, very clean blue.\n\nYou sit down against a pine, only for a moment. The map is inside your coat, dry and safe. Someone will find it. You have made sure of that.\n\nYou breathe your last as the sun clears the ridge, and the light comes down the valley and touches your face. The pass has been found. Thousands will cross it. They will call it by your name.`,
  ],
  [
    'death',
    `Three times your heart stumbles, and the third time it does not get up again.\n\nMother Edda closes your eyes with two fingers. "Rest now," she says. She has said it to a great many people, and she has never grown used to it.\n\nYou are dead. But the child in the next bed is breathing, and the color is coming back into his cheeks, and he will never know what it cost. Edda will. She lights a candle, and writes your name in the book.`,
  ],
  [
    'death',
    `The Hollow King opens his hand, and your life goes out like a candle between two fingers.\n\nThere is no pain. There is a door, and a grey field beyond it, and a figure waiting with an extra cloak over one arm. "You took your time," says your old captain, and drapes it around your shoulders.\n\nBehind you, a very long way off, the throne room burns. You did not win. But you did not kneel, and the grey field is full of people who want to hear about it.`,
  ],
  [
    'death',
    `The troll's fist comes down and the world goes white, then red, then very quiet.\n\nYour hand twitches once toward the horn at your belt. It is Pim who picks it up. It is Pim, twelve years old and shaking, who blows the note that brings the riders down from the hill.\n\nThey arrive too late for you. They are in time for everyone else. That night they carry you home on a shield, and Pim walks beside it the whole way and does not let go of the edge.`,
  ],
  [
    'death',
    `"I can hold it," you say, and it is true, for exactly as long as it needs to be.\n\nThe others go through the door. You hear their boots on the stairs, and then you don't. The ceiling groans. Your shoulders tremble, and you find that you are smiling.\n\nWhen the mountain comes down it makes a sound that is heard in three kingdoms. Your death buys them eleven seconds. It is enough. It is all they needed.`,
  ],
  [
    'death',
    `The arrow was meant for the princess. You didn't think; you simply stepped.\n\nShe holds your hand while the healers shout for more light. You try to tell her it's all right, but the words come out as blood. She nods as if she understood you anyway.\n\nYour story ends here, on the steps of the coronation hall, with the crowd gone silent and the new queen kneeling in the red snow. The first law she signs bears your name.`,
  ],
  [
    'death',
    `The spell needs a life, and there is only yours to give. You finish the last word of it with a steady voice.\n\nLight pours out of you, gold and endless. The rift closes like an eye going to sleep. You feel yourself coming apart, gently, thread by thread, and you are not afraid.\n\nIn the morning there is a ring of flowers where you stood. They bloom all winter. No one in the village can say what kind they are.`,
  ],
  [
    'death',
    `You lose the last throw. The dice stop: one, one.\n\nDeath gathers them up, not unkindly. "Best of seven?" you ask. He seems to consider it. "You have made me laugh," he says, "which is rare. But no."\n\nHe holds the door for you. You look back a single time: the inn, the fire, your body slumped at the table as if asleep, your friends not yet aware that anything has changed. Then you go through, and the door swings shut.`,
  ],
  [
    'death',
    `Acid eats through the last strap, and the breastplate falls away. The ooze closes over your boots, your belt, your chest. You throw the key as hard as you can.\n\nIt rings on the stone. Dara catches it on the second bounce.\n\n"Go," you tell her. She goes. She'll hate herself for it, and she'll live for sixty more years. The cold reaches your chin. You take one more breath, since it's there to be taken. The quest ends here for you. For her, the door is open.`,
  ],
  [
    'death',
    `The wound was never going to close. You both knew it, you and the physician, and you were both too polite to say so.\n\nSo you ride out at dawn with the banner anyway, bandages wet under your mail. The line sees you. The line holds.\n\nWhen it's over they find you still in the saddle, chin on your chest, the horse standing quite still so as not to wake you. You are given a king's burial. You would have found the hat ridiculous.`,
  ],
];
